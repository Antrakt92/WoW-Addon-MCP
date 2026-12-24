import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { coordinateEvidence } from '../src/coordinate-evidence.mjs';
import { loadCatalog } from '../src/data-store.mjs';
import { createServer } from '../src/server.mjs';
import { compareApi, diffVersions } from '../src/version-tools.mjs';

const retail = await loadCatalog();
const forever = await loadCatalog(undefined, { channel: 'forever' });
const reviewedCoordinateBuilds = [
  { channel: 'retail', clientVersion: '12.1.7.71240', commit: 'b742986394310dcfa430a38362b9a36bd3b30d4e' },
  { channel: 'retail', clientVersion: '12.1.7.71263', commit: '7e9910727304619bf239e9ef67f8099200880a78' },
  { channel: 'retail', clientVersion: '12.1.7.71319', commit: '440c243e015489ff216f2f57a92530ee10643c2d' },
  { channel: 'retail', clientVersion: '12.1.7.71368', commit: 'c6528f674dcc25b5fa914bc957059c89ee4e99de' },
  { channel: 'retail', clientVersion: '12.1.7.71401', commit: '80b603e11a77e36327fa890584004bc3eb3a6f6c' },
  { channel: 'retail', clientVersion: '12.1.7.71423', commit: 'ff5f9e75ada8a1114ee161bf83b6ae7dcf80dd32' },
  { channel: 'retail', clientVersion: '12.1.7.71586', commit: '1b7e7107d1f403ecbffa334516e711861f8eb15e' },
  { channel: 'forever', clientVersion: '1.60.1.71139', commit: 'd9c22e32cb240afb82bb2ecefbb78ef935333f59' },
  { channel: 'forever', clientVersion: '1.60.1.71309', commit: 'e52e9b10ac9a55e7e3a7956f407da0872bf8a922' },
  { channel: 'forever', clientVersion: '1.60.1.71346', commit: '733304ddcbc8d5253be566457fd2e95f59985d76' },
  { channel: 'forever', clientVersion: '1.60.1.71427', commit: '28a0b3411eda620d36866662e04400b8d27cdd2f' },
  { channel: 'forever', clientVersion: '1.60.1.71542', commit: 'd3c9f5a2632e742b0314bd01ac547abf30d4b8f5' },
  { channel: 'forever', clientVersion: '1.60.1.71619', commit: '2b3f09328bec9bc7ccc08aa3a15090d0307d86ac' },
];
const coordinateMethods = [
  { fullName: 'ScriptRegion:GetLeft', field: 'left', source: /Blizzard_SpellBookFrameTutorials\.lua#L58-L74$/ },
  { fullName: 'ScriptRegion:GetTop', field: 'top', source: /Blizzard_SpellBookFrameTutorials\.lua#L58-L74$/ },
  { fullName: 'ScriptRegionResizing:SetPoint', field: 'offsetX, offsetY', source: /PixelUtil\.lua#L55-L59$/ },
];
const isReviewedCoordinateBuild = ({ channel, clientVersion, commit }) => reviewedCoordinateBuilds.some((reviewed) => (
  reviewed.channel === channel && reviewed.clientVersion === clientVersion && reviewed.commit === commit
));

test('pinned coordinate evidence retains each reviewed build and source location', () => {
  for (const info of reviewedCoordinateBuilds) {
    for (const { fullName, field, source } of coordinateMethods) {
      const method = { fullName, kind: 'method' };
      const evidence = coordinateEvidence(method, info);
      assert.equal(evidence.status, 'framexml_usage');
      assert.equal(evidence.field, field);
      assert.match(evidence.sourceUrl, source);
      assert.ok(evidence.sourceUrl.includes(`/blob/${info.commit}/`));
      assert.equal(coordinateEvidence({ ...method, kind: 'function' }, info), undefined);
      assert.deepEqual(coordinateEvidence(method, { ...info, clientVersion: info.clientVersion + '0' }), { status: 'unverified', field });
    }
  }
});

test('coordinate evidence describes exact methods for reviewed builds only', async () => {
  const client = new Client({ name: 'coordinate-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['src/cli.mjs'], stderr: 'pipe' }));
  try {
    const targets = [retail, forever].map((catalog) => ({ channel: catalog.entry().channel, version: catalog.entry().clientVersion }));
    const names = ['Frame.GetLeft', 'Frame:GetTop', 'Frame.SetPoint', 'GetTime',
      'SimpleScriptRegion.GetLeft', 'SimpleScriptRegionAPI:GetTop', 'SimpleScriptRegionResizingAPI.SetPoint', 'GetLeft'];
    const lookup = (targets) => client.callTool({ name: 'lookup_apis', arguments: { targets, names, kind: 'function' } });
    const batch = await lookup(targets);
    assert.ok(!batch.isError, batch.content[0]?.text);
    for (const target of batch.structuredContent.targets) {
      const { commit, results } = target;
      const matches = results.map(result => result.matches[0]);
      for (const [index, { fullName, field, source }] of coordinateMethods.entries()) {
        const { entry, coordinateEvidence: evidence } = matches[index];
        assert.equal(entry.fullName, fullName);
        assert.equal(evidence.field, field);
        if (isReviewedCoordinateBuild(target)) {
          assert.equal(evidence.status, 'framexml_usage');
          assert.match(evidence.detail, index === 2 ? /anchored region/ : /queried region/);
          assert.match(evidence.sourceUrl, source);
          assert.ok(evidence.sourceUrl.includes(`/blob/${commit}/`));
        } else {
          assert.deepEqual(evidence, { status: 'unverified', field });
        }
        assert.deepEqual(matches[index + 4], matches[index]);
      }
      assert.equal(matches[3].coordinateEvidence, undefined);
      assert.equal(results[7].status, 'short_name_only');
      assert.ok(results[7].matches.every(({ coordinateEvidence }) => coordinateEvidence === undefined));
    }
    const olderEntry = retail.listVersions().findLast((entry) => !entry.default && !isReviewedCoordinateBuild(entry));
    const older = await lookup([{ channel: 'retail', version: olderEntry.clientVersion }]);
    assert.deepEqual(older.structuredContent.targets[0].results[0].matches[0].coordinateEvidence,
      { status: 'unverified', field: 'left' });
    const single = await client.callTool({ name: 'lookup_api', arguments: { ...targets[0], name: names[2] } });
    assert.match(single.content[0].text, isReviewedCoordinateBuild(retail.entry())
      ? /Coordinate semantics[\s\S]*anchored region[\s\S]*PixelUtil\.lua#L55-L59/
      : /Coordinate semantics[\s\S]*have not been verified for this exact build/);
  } finally {
    await client.close();
  }
});

test('coordinate evidence does not transfer to a custom source commit for the same client build', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-mcp-coordinate-evidence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const info = retail.entry();
  const { dataset } = await retail.store(info.clientVersion);
  const commit = 'c'.repeat(40);
  const file = 'snapshot.json.gz';
  const manifestPath = path.join(root, 'manifest.json');
  const entry = { ...info, file, commit, resourceFile: undefined, resourceCounts: undefined, resourceCoverage: undefined };
  await Promise.all([
    writeFile(path.join(root, file), gzipSync(JSON.stringify({ ...dataset, source: { ...dataset.source, commit } }))),
    writeFile(manifestPath, JSON.stringify({ schemaVersion: 1, channel: info.channel, default: info.version, versions: [entry] })),
  ]);
  const { server } = await createServer({ manifestPath, runtimeDataPath: [] });
  const client = new Client({ name: 'coordinate-custom-catalog-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const target = { channel: info.channel, version: info.clientVersion };
    const result = await client.callTool({ name: 'lookup_apis', arguments: {
      targets: [target], names: ['Frame.GetLeft', 'Frame.GetTop', 'Frame.SetPoint'], kind: 'function',
    } });
    assert.ok(!result.isError, result.content[0]?.text);
    assert.equal(result.structuredContent.targets[0].commit, commit);
    assert.deepEqual(result.structuredContent.targets[0].results.map(({ matches }) => matches[0].coordinateEvidence), [
      { status: 'unverified', field: 'left' }, { status: 'unverified', field: 'top' },
      { status: 'unverified', field: 'offsetX, offsetY' },
    ]);
    const single = await client.callTool({ name: 'lookup_api', arguments: { ...target, name: 'Frame.SetPoint' } });
    assert.match(single.content[0].text, /have not been verified for this exact build/);
    assert.doesNotMatch(single.content[0].text, /PixelUtil\.lua/);
  } finally {
    await client.close();
    await server.close();
  }
});

test('restriction search includes exact events and preserves callable results in both channels', async () => {
  const { server } = await createServer({ runtimeDataPath: [] });
  const client = new Client({ name: 'restriction-search-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    for (const catalog of [retail, forever]) {
      const { channel, clientVersion: version, commit } = catalog.entry();
      const search = async (arguments_) => {
        const result = await client.callTool({ name: 'search_restrictions', arguments: { channel, version, ...arguments_ } });
        assert.ok(!result.isError, result.content[0]?.text);
        assert.ok(result.content[0].text.includes(commit));
        return result.content[0].text;
      };
      const aura = await search({ query: 'UNIT_AURA', limit: 1 });
      assert.match(aura, /## UNIT_AURA\nKind: event/);
      assert.match(aura, /"SecretWhenAurasRestricted": true/);
      const combat = await search({ query: 'C_CombatLog.COMBAT_LOG_EVENT_UNFILTERED', kind: 'event' });
      assert.match(combat, /## COMBAT_LOG_EVENT_UNFILTERED\nKind: event/);
      assert.match(combat, /"HasRestrictions": true/);
      assert.match(await search({ query: 'CombatLogEventUnfiltered', kind: 'event' }), /## COMBAT_LOG_EVENT_UNFILTERED/);
      assert.match(await search({ query: 'CombatLogEventUnfilt', kind: 'event' }), /## COMBAT_LOG_EVENT_UNFILTERED/);
      for (const query of ['canaccesssecrets', 'dropsecretaccess']) {
        assert.match(await search({ query, kind: 'function' }), /"SecureHooksAllowed": false/);
      }
      for (const name of ['UnitHealth', 'UnitGUID']) {
        const exact = await search({ query: name, kind: 'function', limit: 1 });
        assert.deepEqual([...exact.matchAll(/^## (.+)$/gm)].map(([, heading]) => heading), [name]);
      }
      const related = await search({ query: 'UnitHealth', kind: 'function', limit: 2 });
      assert.deepEqual([...related.matchAll(/^## (.+)$/gm)].map(([, heading]) => heading), [
        'UnitHealth', 'C_Secrets.ShouldUnitHealthMaxBeSecret',
      ]);
      assert.match(await search({ query: 'C_Tutorial.GetCombatEventInfo', kind: 'function' }), /"RequireNPERestricted": true/);
      assert.match(await search({ query: 'UNIT_AURA', kind: 'function' }), /No matching WoW API entries found/);
      assert.match(await search({ query: 'PLAYER_LOGIN', kind: 'event' }), /No matching WoW API entries found/);
      assert.match(await search({ query: 'CHAT_MSG_ACHIEVEMENT', kind: 'event' }), /No matching WoW API entries found/);
      assert.match(await search({ query: 'AbbreviatedNumberFormatter:Copy', kind: 'function' }), /No matching WoW API entries found/);
      const afk = await search({ query: 'CHAT_MSG_AFK', kind: 'event' });
      assert.match(afk, /"SecretInChatMessagingLockdown": true/);
      assert.match(afk, /"NeverSecret": true/);
      const combatPayload = await search({ query: 'UNIT_COMBAT', kind: 'event' });
      assert.match(combatPayload, /"Name": "amount"[\s\S]*"SecretValue": true/);
      const eventLimit = await search({ kind: 'event', limit: 1 });
      assert.equal([...eventLimit.matchAll(/^Kind: event$/gm)].length, 1);
      const slider = await search({ query: 'SimpleSlider.SetOrientation', kind: 'function' });
      assert.match(slider, /## Slider:SetOrientation\nKind: function/);
      assert.match(slider, /SecretArguments/);
    }
  } finally {
    await client.close();
    await server.close();
  }
});

test('default MCP exposes both channels with required per-call targets and no implicit selection', { timeout: 20_000 }, async () => {
  const client = new Client({ name: 'multi-channel-test', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ['src/cli.mjs'], cwd: process.cwd(), stderr: 'pipe' }));
    const call = async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, result.content[0]?.text);
      return result.content[0].text;
    };
    const { tools } = await client.listTools();
    const singleBuild = tools.filter((tool) => !['list_versions', 'get_api_history', 'compare_api', 'diff_versions', 'get_local_client_builds', 'lookup_apis'].includes(tool.name));
    assert.equal(singleBuild.length, 13);
    for (const tool of singleBuild) {
      assert.ok(tool.inputSchema.required.includes('channel'), tool.name);
      assert.ok(tool.inputSchema.required.includes('version'), tool.name);
      assert.deepEqual(tool.inputSchema.properties.channel.enum, ['retail', 'forever']);
    }
    for (const name of ['compare_api', 'diff_versions']) {
      const schema = tools.find((t) => t.name === name).inputSchema;
      for (const key of ['from_channel', 'from_version', 'to_channel', 'to_version']) assert.ok(schema.required.includes(key), name + ':' + key);
    }
    assert.ok(tools.find((t) => t.name === 'get_api_history').inputSchema.required.includes('channel'));
    const versions = await call('list_versions');
    for (const catalog of [retail, forever]) {
      assert.ok(versions.includes(catalog.entry().clientVersion));
      assert.ok(versions.includes(catalog.entry().commit));
    }
    const filtered = await call('list_versions', { channel: 'forever' });
    assert.ok(filtered.includes(forever.entry().clientVersion));
    assert.ok(!filtered.includes(retail.entry().clientVersion));

    const queries = [
      ['get_dataset_info', {}],
      ['lookup_api', { name: 'C_UnitAuras.GetAuraDataByIndex' }],
      ['search_api', { query: 'GetAuraDataByIndex' }],
      ['get_namespace', { namespace: 'C_UnitAuras' }],
      ['get_widget_methods', { name: 'Frame' }],
      ['get_enum', { name: 'PowerType' }],
      ['get_event', { name: 'PLAYER_LOGIN' }],
      ['search_restrictions', { query: 'GetAuraDataByIndex' }],
      ['lookup_resource', { query: 'BackdropTemplate', kind: 'template' }],
      ['search_resources', { query: 'BackdropTemplate', kind: 'template', limit: 1 }],
      ['lookup_engine_api', { name: 'CreateFrame' }],
      ['get_migration_guidance', { name: 'UnitAura' }],
      ['lookup_runtime_resource', { name: 'missing', kind: 'cvar' }],
    ];
    // Concurrent calls exercise both catalogs without a shared active-game setting.
    await Promise.all([retail, forever].flatMap((catalog) => queries.map(async ([name, args]) => {
      const entry = catalog.entry();
      const result = await call(name, { ...args, channel: entry.channel, version: entry.clientVersion });
      assert.ok(result.includes(entry.clientVersion), name);
      assert.ok(result.includes(entry.commit), name);
    })));

    for (const { channel, clientVersion: version } of [retail.entry(), forever.entry()]) {
      const event = name => call('get_event', { channel, version, name });
      assert.match(await event('UnitAura'), /Alias match.*UNIT_AURA/);
      assert.match(await event('unit_aura'), /Alias match.*UNIT_AURA/);
      assert.doesNotMatch(await event('UNIT_AURA'), /Alias match/);
    }
    const request = {
      targets: [retail, forever].map((catalog) => ({ channel: catalog.entry().channel, version: catalog.entry().clientVersion })),
      names: ['UnitStat', 'GetAuraDataByIndex', 'PLAYER_LOGIN', 'NotAnApiAtAll', 'GetQuestLogQuestText'],
    };
    const batch = await client.callTool({ name: 'lookup_apis', arguments: request });
    assert.ok(!batch.isError, batch.content[0]?.text);
    assert.deepEqual(JSON.parse(batch.content[0].text), batch.structuredContent);
    for (const [index, side] of batch.structuredContent.targets.entries()) {
      const entry = [retail, forever][index].entry();
      assert.equal(side.channel, entry.channel);
      assert.equal(side.clientVersion, entry.clientVersion);
      assert.equal(side.commit, entry.commit);
      assert.deepEqual(side.results.map((item) => item.status), ['found', 'short_name_only', 'found', 'missing', 'missing']);
      assert.equal(side.results[0].matches[0].entry.metadata.SecretWhenUnitStatsRestricted, true);
      assert.ok(side.results[0].matches[0].sourceUrl.includes(entry.commit));
      assert.equal(side.results[2].matches[0].entryKind, 'event');
      assert.deepEqual(side.results[3].matches, []);
      assert.equal(side.results[0].sourceEvidence, undefined);
      assert.equal(side.results[3].sourceEvidence.status, 'no_source_match');
      const source = side.results[4].sourceEvidence;
      assert.equal(source.status, 'source_matches');
      assert.equal(source.coverage, index === 0 ? 'complete' : 'partial');
      assert.ok(source.totalMatches > source.matches.length);
      assert.ok(source.matches.every((match) => match.sourceKind === 'framexml-reference'
        && match.sourceUrl.includes(`/blob/${entry.commit}/`) && /#L\d+$/.test(match.sourceUrl)));
    }
    for (const [name, symbol] of [['lookup_engine_api', 'CreateFrame'], ['get_migration_guidance', 'UnitAura']]) {
      const evidence = JSON.parse((await call(name, { channel: 'retail', version: '12.1.0.69587', name: symbol })).split('\n\n')[1]);
      assert.equal(evidence.available, true);
      assert.equal(evidence.entry.name, symbol);
      assert.equal(evidence.selectedClientVersion, '12.1.0.69587');
      const current = JSON.parse((await call(name, { channel: 'retail', version: 'latest', name: symbol })).split('\n\n')[1]);
      assert.equal(current.available, false);
    }
    const reviewedTarget = { channel: 'retail', version: '12.1.0.69587' };
    if (!retail.listVersions().some(({ clientVersion }) => clientVersion === reviewedTarget.version)) {
      for (const [name, args] of [
        ['lookup_api', { ...reviewedTarget, name: 'CreateFrame' }],
        ['lookup_apis', { targets: [request.targets[1], reviewedTarget], names: ['CreateFrame'] }],
      ]) {
        const failure = await client.callTool({ name, arguments: args });
        assert.equal(failure.isError, true, name);
        assert.equal(failure.structuredContent, undefined, name);
        assert.match(failure.content[0].text, /Unsupported retail version.*12\.1\.0\.69587/);
        assert.match(failure.content[0].text, /lookup_engine_api.*get_migration_guidance/);
      }
    }
    for (const invalid of [
      { ...request, names: [] },
      { ...request, names: [' '] },
      { ...request, names: Array(9).fill('UnitStat') },
      { ...request, targets: [] },
      { ...request, targets: [...request.targets, request.targets[0]] },
      { ...request, targets: [{ version: request.targets[0].version }] },
      { ...request, targets: [request.targets[0], { channel: 'forever', version: request.targets[0].version }] },
    ]) {
      const failure = await client.callTool({ name: 'lookup_apis', arguments: invalid });
      assert.equal(failure.isError, true, JSON.stringify(invalid));
      assert.equal(failure.structuredContent, undefined);
    }
    for (const target of request.targets) {
      const legacy = await call('lookup_api', { ...target, name: 'GetQuestLogQuestText', kind: 'function' });
      assert.match(legacy, /No matching WoW API entries found/);
      assert.match(legacy, /FrameXML evidence/);
      assert.match(legacy, /QuestInfo\.lua#L\d+/);
      const wrongKind = await call('lookup_api', { ...target, name: 'GetQuestLogQuestText', kind: 'event' });
      assert.doesNotMatch(wrongKind, /FrameXML evidence/);
      const widget = await call('get_widget_methods', { ...target, name: 'Frame' });
      assert.match(widget, /Inherits:/);
      assert.match(widget, /Frame:GetBoundsRect\(\).*ConditionalSecret/);
      assert.doesNotMatch(widget, /Inherited method coverage is partial/);
      const model = await call('get_widget_methods', { ...target, name: 'CinematicModel' });
      assert.match(model, /Inherited method coverage is partial\. No catalog entry was found for PlayerModel\./);
      assert.match(model, /CinematicModel:/);
      const directModel = await call('get_widget_methods', { ...target, name: 'CinematicModel', include_inherited: false });
      assert.doesNotMatch(directModel, /Inherited method coverage is partial/);
      const slider = await call('get_widget_methods', { ...target, name: 'SimpleSliderAPI', include_inherited: false });
      assert.match(slider, /Slider:SetOrientation\(orientation: Orientation\)/);
      assert.doesNotMatch(slider, /ScriptRegion:SetScript/);
      const restrictions = await call('search_restrictions', { ...target, query: 'SimpleSlider.SetOrientation' });
      assert.match(restrictions, /Slider:SetOrientation/);
      assert.match(restrictions, /SecretArguments/);
      const absentNamespace = await call('get_namespace', { ...target, namespace: 'C_NoSuchNamespace' });
      assert.match(absentNamespace, /No matching namespace.*search_api/);
    }
    const info = JSON.parse(await call('get_dataset_info', { channel: 'forever', version: 'latest' }));
    assert.equal(info.selected.clientVersion, forever.entry().clientVersion);
    const missing = await call('lookup_api', { name: 'NotAnApiAtAll', channel: 'forever', version: 'latest' });
    assert.match(missing, /No matching/);
    assert.ok(missing.includes(forever.entry().commit));
    const history = await call('get_api_history', { name: 'C_UnitAuras.GetAuraDataByIndex', channel: 'forever' });
    assert.match(history, /Forever beta/);
    assert.ok(!history.includes(retail.entry().clientVersion));

    for (const args of [
      { name: 'GetTime' },
      { name: 'GetTime', version: 'latest' },
      { name: 'GetTime', channel: 'forever' },
      { name: 'GetTime', channel: 'forever', version: ' ' },
      { name: 'GetTime', channel: 'classic', version: 'latest' },
      { name: 'GetTime', channel: 'retail', version: forever.entry().clientVersion },
      { name: 'GetTime', channel: 'forever', version: retail.entry().clientVersion },
      { name: 'GetTime', channel: 'forever', version: '1.60.1.1' },
    ]) assert.equal((await client.callTool({ name: 'lookup_api', arguments: args })).isError, true, JSON.stringify(args));
    for (const [name, args] of [
      ['lookup_api', { name: ' ' }],
      ['search_api', { query: ' ' }],
      ['lookup_resource', { query: ' ' }],
      ['search_resources', { query: ' ' }],
      ['get_namespace', { namespace: ' ' }],
      ['get_widget_methods', { name: ' ' }],
      ['get_enum', { name: ' ' }],
      ['get_event', { name: ' ' }],
      ['lookup_runtime_resource', { name: ' ', kind: 'symbol' }],
      ['lookup_engine_api', { name: ' ' }],
      ['get_migration_guidance', { name: ' ' }],
      ['search_api', { query: 'Unit', limit: 51 }],
      ['search_resources', { query: 'Frame', offset: -1 }],
      ['lookup_resource', { query: 'Frame', kind: 'invalid' }],
    ]) {
      const result = await client.callTool({ name, arguments: { ...args, channel: 'forever', version: 'latest' } });
      assert.equal(result.isError, true, name + ': ' + JSON.stringify(args));
    }
    assert.equal((await client.callTool({ name: 'get_api_history', arguments: { name: 'GetTime', channel: 'forever', from_version: retail.entry().version } })).isError, true);

    const target = { from_channel: 'retail', from_version: retail.entry().clientVersion, to_channel: 'forever', to_version: forever.entry().clientVersion };
    assert.equal((await client.callTool({ name: 'diff_versions', arguments: { ...target, namespace: ' ' } })).isError, true);
    const historicalTarget = { ...target, from_version: retail.entry('12.1.5').clientVersion };
    for (const [name, args] of [['compare_api', { name: 'C_GamepadTargeting.Enable' }], ['diff_versions', { namespace: 'C_GamepadTargeting' }]]) {
      const result = await call(name, { ...args, ...historicalTarget });
      assert.match(result, /Cross-channel comparison/);
      assert.ok(result.includes(historicalTarget.from_version));
      assert.ok(result.includes(forever.entry().clientVersion));
      assert.match(result, name === 'compare_api' ? /^Status: added$/m : /\(added [1-9]\d*,/);
      const { to_channel, ...incomplete } = historicalTarget;
      assert.equal((await client.callTool({ name, arguments: { ...args, ...incomplete } })).isError, true);
    }

    const firstDiff = await client.callTool({ name: 'diff_versions', arguments: { ...target, change: 'added', limit: 1 } });
    const secondDiff = await client.callTool({ name: 'diff_versions', arguments: { ...target, change: 'added', limit: 1, offset: 1 } });
    for (const response of [firstDiff, secondDiff]) {
      assert.ok(!response.isError, response.content[0]?.text);
      assert.match(response.content[0].text, /Showing 1 of \d+ matching added entries/);
      assert.equal(response.structuredContent.changes.length, 1);
    }
    assert.equal(firstDiff.structuredContent.nextOffset, 1);
    assert.equal(secondDiff.structuredContent.offset, 1);
    assert.notEqual(firstDiff.structuredContent.changes[0].identity, secondDiff.structuredContent.changes[0].identity);
    const endDiff = await client.callTool({ name: 'diff_versions', arguments: {
      ...target, change: 'added', offset: firstDiff.structuredContent.matching,
    } });
    assert.ok(!endDiff.isError, endDiff.content[0]?.text);
    assert.deepEqual(endDiff.structuredContent.changes, []);
    assert.equal(endDiff.structuredContent.nextOffset, null);
    assert.equal((await client.callTool({ name: 'diff_versions', arguments: { ...target, offset: -1 } })).isError, true);
  } finally { await client.close(); }
});

test('batch lookup and diff preserve exact FrameXML evidence without inventing API changes', async () => {
  const { server } = await createServer({ runtimeDataPath: [] });
  const client = new Client({ name: 'framexml-diff-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const retailTarget = retail.entry('12.1.7');
  const foreverTarget = forever.entry();
  const names = ['C_LFGList.GetApplicants', 'C_LFGList.GetAvailableActivities', 'C_LFGList.GetSearchResultMemberCounts'];
  const selectors = {
    from_channel: 'retail', from_version: retailTarget.clientVersion,
    to_channel: 'forever', to_version: foreverTarget.clientVersion,
  };
  function checkLocation(match, target) {
    assert.equal(match.sourceKind, 'framexml-reference');
    assert.ok(match.sourceLine > 0);
    assert.equal(match.sourceUrl, `https://github.com/Gethe/wow-ui-source/blob/${target.commit}/${match.sourceFile}#L${match.sourceLine}`);
  }
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const batch = await client.callTool({ name: 'lookup_apis', arguments: {
      names: [...names, 'FontString.SetSpacing'],
      targets: [retailTarget, foreverTarget].map(({ channel, clientVersion }) => ({ channel, version: clientVersion })),
    } });
    assert.ok(!batch.isError, batch.content[0]?.text);
    const [retailLookup, foreverLookup] = batch.structuredContent.targets.map((target) => target.results);
    assert.equal(retailLookup[0].status, 'missing');
    assert.deepEqual(retailLookup[0].matches, []);
    assert.equal(retailLookup[0].sourceEvidence.matches[0].sourceLine, 1878);
    checkLocation(retailLookup[0].sourceEvidence.matches[0], retailTarget);
    const pinnedForeverSearch = ['1.60.1.71139', '1.60.1.71309', '1.60.1.71346', '1.60.1.71427', '1.60.1.71542', '1.60.1.71619'].includes(foreverTarget.clientVersion);
    if (pinnedForeverSearch) {
      assert.deepEqual(foreverLookup[0].sourceEvidence, {
        status: 'no_source_match', coverage: 'partial', totalMatches: 0, matches: [],
      });
      for (const result of foreverLookup.slice(1, 3)) {
        assert.equal(result.status, 'missing');
        assert.deepEqual(result.matches, []);
        checkLocation(result.sourceEvidence.matches[0], foreverTarget);
      }
    }
    for (const result of [retailLookup[3], foreverLookup[3]]) {
      assert.equal(result.status, 'found');
      assert.equal(result.matches[0].entry.fullName, 'FontString:SetSpacing');
      assert.equal(result.matches[0].entry.sourceKind, 'blizzard-documentation');
    }

    const args = { ...selectors, kind: 'function', namespace: 'C_LFGList', limit: 1 };
    const baseline = await client.callTool({ name: 'diff_versions', arguments: args });
    const compared = await client.callTool({ name: 'diff_versions', arguments: {
      ...args, source_names: [...names, 'FontString.SetSpacing', 'AuraContainer.SetUnit'],
    } });
    assert.ok(!baseline.isError, baseline.content[0]?.text);
    assert.ok(!compared.isError, compared.content[0]?.text);
    const { sourceComparisons, ...unchangedDiff } = compared.structuredContent;
    assert.deepEqual(unchangedDiff, baseline.structuredContent);
    assert.equal(sourceComparisons[0].name, names[0]);
    assert.equal(sourceComparisons[0].from.declaration, 'not_cataloged');
    assert.deepEqual(sourceComparisons[0].from.sourceEvidence, retailLookup[0].sourceEvidence);
    if (pinnedForeverSearch) {
      assert.equal(sourceComparisons[0].to.declaration, 'not_cataloged');
      assert.deepEqual(sourceComparisons[0].to.sourceEvidence, foreverLookup[0].sourceEvidence);
      checkLocation(sourceComparisons[2].to.sourceEvidence.matches[0], foreverTarget);
    }
    assert.equal(sourceComparisons[3].from.declaration, 'blizzard_documentation');
    assert.equal(sourceComparisons[4].from.declaration, 'catalog_only');
    assert.match(compared.content[0].text, /FrameXML evidence for requested names/);
    assert.ok(compared.content[0].text.includes(retailLookup[0].sourceEvidence.matches[0].sourceUrl));
    assert.equal((await client.callTool({ name: 'diff_versions', arguments: {
      ...args, source_names: Array(9).fill(names[0]),
    } })).isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});

test('unavailable or broken FrameXML archives preserve independent API lookup results', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-mcp-source-evidence-'));
  const manifestPath = path.join(root, 'manifest.json');
  const { resourceFile: _, resourceCounts: _counts, resourceCoverage: _coverage, ...entry } = retail.entry();
  const file = fileURLToPath(retail.datasetPath(entry));
  try {
    for (const [resourceFile, status] of [[undefined, 'source_unavailable'], ['absent.json.gz', 'source_error']]) {
      await writeFile(manifestPath, JSON.stringify({
        schemaVersion: 1, channel: 'retail', default: entry.version,
        versions: [{ ...entry, resourceFile, file, commitDate: resourceFile ? 'invalid-date' : undefined }],
      }));
      const { server } = await createServer({ manifestPath, runtimeDataPath: [] });
      const client = new Client({ name: 'source-evidence-test', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      try {
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        const versions = await client.callTool({ name: 'list_versions' });
        assert.ok(!versions.isError, versions.content[0]?.text);
        assert.match(versions.content[0].text, /date unavailable/);
        const result = await client.callTool({ name: 'lookup_apis', arguments: {
          targets: [{ channel: 'retail', version: entry.clientVersion }], names: ['UnitStat', 'GetQuestLogQuestText'],
        } });
        assert.ok(!result.isError, result.content[0]?.text);
        const [documented, missing] = result.structuredContent.targets[0].results;
        assert.equal(documented.status, 'found');
        assert.equal(documented.sourceEvidence, undefined);
        assert.equal(missing.status, 'missing');
        assert.deepEqual(missing.sourceEvidence, { status, coverage: 'unknown', totalMatches: 0, matches: [] });
        const diff = await client.callTool({ name: 'diff_versions', arguments: {
          from_version: entry.clientVersion, to_version: entry.clientVersion, source_names: ['GetQuestLogQuestText'],
        } });
        assert.ok(!diff.isError, diff.content[0]?.text);
        assert.equal(diff.structuredContent.total, 0);
        assert.deepEqual(diff.structuredContent.sourceComparisons[0].from.sourceEvidence, missing.sourceEvidence);
      } finally {
        await client.close();
        await server.close();
      }
    }
  } finally {
    await rm(manifestPath, { force: true });
    await rmdir(root);
  }
});

test('new connections identify the catalog they loaded without changing an existing connection', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-mcp-generation-'));
  const manifestPath = path.join(root, 'manifest.json');
  const current = forever.entry();
  const previous = { ...current, clientVersion: '1.60.1.1', build: '1' };
  const clients = [];
  const servers = [];
  async function connect(entry) {
    await writeFile(manifestPath, JSON.stringify({
      schemaVersion: 1, channel: 'forever', default: entry.version, versions: [entry],
    }));
    const { server } = await createServer({ manifestPath, runtimeDataPath: [] });
    servers.push(server);
    const client = new Client({ name: 'catalog-identity-test', version: '1' });
    clients.push(client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  }
  const provenance = (result) => {
    const value = result._meta?.['wow-addon-api/catalog'];
    assert.ok(value, 'Expected catalog identity on this result');
    assert.match(result.content.at(-1).text, /Catalog generation/);
    assert.match(value.catalogs[0].manifestSha256, /^[0-9a-f]{64}$/);
    return value;
  };
  try {
    const old = await connect(previous);
    const before = provenance(await old.callTool({ name: 'list_versions' }));
    const fresh = await connect(current);
    const newer = provenance(await fresh.callTool({ name: 'list_versions' }));
    for (const name of ['list_versions', 'get_local_client_builds']) {
      const pinned = await old.callTool({ name, arguments: {} });
      assert.match(pinned.content.at(-1).text, /forever manifest changed.*Reconnect/);
      assert.deepEqual(provenance(pinned), before);
      assert.doesNotMatch((await fresh.callTool({ name, arguments: {} })).content.at(-1).text, /Reconnect/);
    }
    const args = { name: 'get_dataset_info', arguments: { version: current.clientVersion } };
    const stale = await old.callTool(args);
    assert.equal(stale.isError, true);
    assert.match(stale.content[0].text, /Unsupported forever version/);
    assert.deepEqual(provenance(stale), before);
    assert.equal(before.catalogs[0].defaultClientVersion, previous.clientVersion);
    const updated = await fresh.callTool(args);
    assert.ok(!updated.isError, updated.content[0].text);
    assert.equal(JSON.parse(updated.content[0].text).selected.clientVersion, current.clientVersion);
    assert.deepEqual(provenance(updated), newer);
    assert.equal(newer.catalogs[0].defaultClientVersion, current.clientVersion);
    assert.notEqual(newer.catalogs[0].manifestSha256, before.catalogs[0].manifestSha256);
    const reopened = provenance(await (await connect(current)).callTool({ name: 'list_versions' }));
    assert.notEqual(newer.instanceId, reopened.instanceId);
    assert.deepEqual(newer.catalogs, reopened.catalogs);
    await writeFile(manifestPath, '{');
    const interrupted = await fresh.callTool({ name: 'list_versions' });
    assert.ok(!interrupted.isError);
    assert.match(interrupted.content.at(-1).text, /Could not verify the forever manifest/);
    assert.deepEqual(provenance(interrupted), newer);
  } finally {
    for (const client of clients) await client.close();
    for (const server of servers) await server.close();
    await rm(manifestPath, { force: true });
    await rmdir(root);
  }
});

test('local build report keeps exact matches, stale snapshots and missing clients distinct', { timeout: 20_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-mcp-'));
  const client = new Client({ name: 'local-build-test', version: '1' });
  try {
    const retailVersion = retail.entry().clientVersion;
    const foreverVersion = forever.entry().clientVersion;
    const metadata = path.join(root, '.build.info');
    const writeMetadata = (rows) => writeFile(metadata, '\uFEFFProduct!STRING:0|Active!DEC:1|Version!STRING:0\r\n' + rows.join('\r\n'));
    await writeMetadata([`wow|1|${retailVersion}`, 'wowf|0|1.60.1.1', `wowf|1|${foreverVersion}`, 'wowt|1|12.1.7.1']);
    for (const directory of ['_retail_', '_forever_']) {
      await mkdir(path.join(root, directory));
      await writeFile(path.join(root, directory, 'Wow.exe'), '');
    }
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ['src/cli.mjs'], cwd: process.cwd(), stderr: 'pipe', env: { WOW_INSTALL_ROOT: root },
    }));
    const report = async () => {
      const result = await client.callTool({ name: 'get_local_client_builds' });
      assert.ok(!result.isError, result.content[0]?.text);
      assert.deepEqual(result.structuredContent.clients, JSON.parse(result.content[0].text));
      return result.structuredContent.clients;
    };
    const matched = await report();
    assert.deepEqual(matched.map((row) => [row.channel, row.installedVersion, row.status, row.exactCatalogCommit]), [
      ['retail', retailVersion, 'exact_match', retail.entry().commit],
      ['forever', foreverVersion, 'exact_match', forever.entry().commit],
    ]);
    assert.ok(matched.every((row) => row.catalogHint === undefined));
    await writeMetadata([`wow|1|${retailVersion}`, 'wowf|1|1.60.1.1']);
    const [, stale] = await report();
    assert.equal(stale.status, 'build_not_cataloged');
    assert.equal(stale.latestCatalogVersion, foreverVersion);
    assert.equal(stale.exactCatalogCommit, null);
    assert.equal(stale.catalogHint, undefined);
    const [major, minor, patch, build] = retailVersion.split('.').map(Number);
    const newerBuild = `${major}.${minor}.${patch}.${build + 1}`;
    await writeMetadata([`wow|1|${newerBuild}`, `wowf|1|${foreverVersion}`]);
    const [lagging] = await report();
    assert.equal(lagging.status, 'build_not_cataloged');
    assert.equal(lagging.latestCatalogVersion, retailVersion);
    assert.equal(lagging.exactCatalogCommit, null);
    assert.match(lagging.catalogHint, /newer than the latest snapshot for this patch/);
    await writeMetadata([`wow|1|${major}.${minor}.${patch + 1}.${build + 1}`, `wowf|1|${foreverVersion}`]);
    const [differentPatch] = await report();
    assert.equal(differentPatch.status, 'build_not_cataloged');
    assert.equal(differentPatch.catalogHint, undefined);
    await writeMetadata([`wow|1|${retailVersion}`, 'wowf|1|1.60.1.1', `wowf|1|${foreverVersion}`]);
    assert.equal((await report())[1].status, 'build_metadata_unavailable');
    await rm(path.join(root, '_forever_', 'Wow.exe'));
    assert.equal((await report())[1].status, 'client_not_found');
  } finally {
    await client.close();
    await rm(path.join(root, '.build.info'), { force: true });
    for (const directory of ['_retail_', '_forever_']) {
      await rm(path.join(root, directory, 'Wow.exe'), { force: true });
    }
    // Temporary directories contain only the known fixture paths above.
    for (const directory of ['_retail_', '_forever_']) {
      await rmdir(path.join(root, directory)).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    }
    await rmdir(root);
  }
});

test('CLI handles help and rejects malformed options without opening stdio', () => {
  const run = (...args) => spawnSync(process.execPath, ['src/cli.mjs', ...args], { encoding: 'utf8', timeout: 5_000 });
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--channel retail\|forever/);
  const supported = run('--channel=forever', '--dataset-info');
  assert.equal(supported.status, 0, supported.stderr);
  assert.equal(JSON.parse(supported.stdout).selected.clientVersion, forever.entry().clientVersion);
  for (const args of [
    ['--list-version'], ['forever'], ['--channel'], ['--channel', 'classic'],
    ['--runtime-data'], ['--runtime-data='], ['--version', '--list-versions'],
  ]) {
    const result = run(...args);
    assert.equal(result.error, undefined, args.join(' '));
    assert.notEqual(result.status, 0, args.join(' '));
    assert.equal(result.stdout, '');
    assert.ok(result.stderr);
  }
});

test('CLI can inspect catalog builds while configured runtime data is unavailable', () => {
  const run = (...args) => spawnSync(process.execPath, ['src/cli.mjs', ...args], {
    encoding: 'utf8', timeout: 5_000,
    env: { ...process.env, WOW_API_RUNTIME_DATA: 'missing-runtime-inventory-fixture.json' },
  });
  const info = run('--dataset-info');
  assert.equal(info.status, 0, info.stderr);
  assert.equal(JSON.parse(info.stdout).channels.length, 2);
  const versions = run('--list-versions', '--channel', 'forever');
  assert.equal(versions.status, 0, versions.stderr);
  assert.match(versions.stdout, /160|1\.60/);
  const runtime = run();
  assert.equal(runtime.status, 1);
  assert.equal(runtime.stdout, '');
  assert.match(runtime.stderr, /missing-runtime-inventory-fixture\.json/);
});

test('cross-channel comparisons preserve direction, exact identities, and target restrictions', async () => {
  const forward = await compareApi(retail, 'C_GamepadTargeting.Enable', '12.1.5', 'latest', 'function', forever);
  assert.equal(forward.comparisons[0].status, 'added');
  const reverse = await compareApi(forever, 'C_GamepadTargeting.Enable', 'latest', '12.1.5', 'function', retail);
  assert.equal(reverse.comparisons[0].status, 'removed');
  const restricted = await compareApi(retail, 'C_UnitAuras.GetAuraDataByIndex', 'latest', 'latest', 'function', forever);
  assert.equal(restricted.comparisons[0].before.metadata.RequiresUnitAuraAccess, true);
  assert.equal(restricted.comparisons[0].after.metadata.RequiresUnitAuraAccess, true);
  const diff = await diffVersions(retail, '12.1.5', 'latest', { toCatalog: forever, namespace: 'C_GamepadTargeting' });
  assert.ok(diff.counts.added > 0);
  assert.equal(diff.from.channel, 'retail');
  assert.equal(diff.to.channel, 'forever');
  await assert.rejects(compareApi(retail, 'GetTime', forever.entry().version, 'latest', 'function', forever), /Unsupported retail version/);
});

for (const channel of ['retail', 'forever']) test(`${channel} compatibility mode rejects explicit requests for the other channel`, async () => {
  const client = new Client({ name: 'restricted-test', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ['src/cli.mjs', '--channel', channel], cwd: process.cwd(), stderr: 'pipe' }));
    const other = channel === 'retail' ? 'forever' : 'retail';
    const { tools } = await client.listTools();
    const lookup = tools.find((t) => t.name === 'lookup_api');
    assert.ok(!lookup.inputSchema.required.includes('channel'));
    assert.ok(!lookup.inputSchema.required.includes('version'));
    const ordinary = await client.callTool({ name: 'lookup_api', arguments: { name: 'GetTime' } });
    assert.ok(!ordinary.isError);
    const rejected = await client.callTool({ name: 'lookup_api', arguments: { name: 'GetTime', channel: other, version: 'latest' } });
    assert.equal(rejected.isError, true);
    assert.equal((await client.callTool({ name: 'list_versions', arguments: { channel: other } })).isError, true);
    assert.equal((await client.callTool({ name: 'compare_api', arguments: { name: 'GetTime', from_version: 'latest', to_channel: other } })).isError, true);
  } finally { await client.close(); }
});

test('CLI discovery lists both channels by default and retains single-channel output', () => {
  const info = JSON.parse(execFileSync(process.execPath, ['src/cli.mjs', '--dataset-info'], { encoding: 'utf8' }));
  assert.deepEqual(info.channels.map((c) => c.channel), ['retail', 'forever']);
  const versions = execFileSync(process.execPath, ['src/cli.mjs', '--list-versions'], { encoding: 'utf8' });
  assert.match(versions, /retail\t12\.1\.0/);
  assert.match(versions, /forever\t1\.60\.1/);
  const restricted = JSON.parse(execFileSync(process.execPath, ['src/cli.mjs', '--channel', 'forever', '--dataset-info'], { encoding: 'utf8' }));
  assert.equal(restricted.channel, 'forever');
});
