import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { readFile, mkdtemp, rmdir, unlink, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from 'fengari';
import { loadRuntimeData, loadRuntimeSnapshots, runtimeLookup, runtimeSchema } from '../src/runtime-data.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { channelManifest } from '../src/channels.mjs';

const source = await readFile(new URL('../tools/WowApiSnapshot/Collector.lua', import.meta.url), 'utf8');
function collect(request, version = '12.1.0', build = '69587', interfaceVersion = 120100, projectId = 1) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  const script = String.raw`
    WOW_PROJECT_ID, WOW_PROJECT_MAINLINE, WOW_PROJECT_CAMELOT = ${projectId}, 1, 18
    function GetBuildInfo() return "${version}", "${build}", "Aug 27 2026", ${interfaceVersion} end
    function GetLocale() return "enUS" end
    function date() return "2026-09-05T15:00:00Z" end
    C_CVar = { GetCVarInfo = function(name)
      if name == "failed" then error("not available") end
      if name == "missing" then return nil end
      if name == "badFlag" then return "PRIVATE_CURRENT_SETTING", "1", 0, false, true, false, false end
      if name == "longDefault" then return "PRIVATE_CURRENT_SETTING", string.rep("a", 65537), true, false, true, false, false end
      return "PRIVATE_CURRENT_SETTING", "1", true, false, true, false, false
    end }
    C_Texture = { GetAtlasInfo = function(name)
      if name == "missing" then return nil end
      if name == "partial" then return { width=32, height=16 } end
      if name == "nonfinite" then
        return { width=math.huge, height=16, leftTexCoord=0, rightTexCoord=0.5,
          topTexCoord=0.25, bottomTexCoord=1, tilesHorizontally=false, tilesVertically=false }
      end
      return { width=32, height=16, leftTexCoord=0, rightTexCoord=0.5,
        topTexCoord=0.25, bottomTexCoord=1, tilesHorizontally=false, tilesVertically=true }
    end }
    EXAMPLE_LOCALIZED = "Count %d\n\"quoted\"\\path ä你好"
    LIMIT_LOCALIZED = string.rep("a", 65536)
    LONG_LOCALIZED = string.rep("a", 65537)
    RESTRICTED_LOCALIZED = "SIMULATED_RESTRICTED_TEXT"
    function issecretvalue(value) return value == RESTRICTED_LOCALIZED end
    local addon = {}
    local function module(...)
    ${source}
    end
    module("WowApiSnapshot", addon)
    return addon.export(${request})
  `;
  try {
    const status = lauxlib.luaL_dostring(state, to_luastring(script));
    assert.equal(status, lua.LUA_OK, to_jsstring(lua.lua_tostring(state, -1)));
    return to_jsstring(lua.lua_tostring(state, -1));
  } finally { lua.lua_close(state); }
}

function collectForCatalog(request, entry, channel) {
  const [major, minor, patch, build] = entry.clientVersion.split('.');
  const interfaceVersion = Number(major) * 10000 + Number(minor) * 100 + Number(patch);
  return JSON.parse(collect(request, entry.version, build, interfaceVersion, channel === 'forever' ? 18 : 1));
}

test('Lua collector exports only requested metadata, preserves text, and omits current settings', () => {
  const json = collect('{cvars={"example","missing","failed"}, atlases={"example","missing"}, symbols={"C_CVar.GetCVarInfo","noSuchName"}, globalStrings={"EXAMPLE_LOCALIZED"}}');
  assert.ok(!json.includes('PRIVATE_CURRENT_SETTING'));
  const snapshot = runtimeSchema.parse(JSON.parse(json));
  assert.equal(snapshot.records.globalStrings[0].value, 'Count %d\n"quoted"\\path ä你好');
  assert.equal(snapshot.records.cvars.length, 1);
  assert.deepEqual(snapshot.failed.cvars, ['failed']);
  assert.deepEqual(snapshot.missing.cvars, ['missing']);
  assert.deepEqual(snapshot.missing.atlases, ['missing']);
  assert.deepEqual(snapshot.missing.symbols, ['noSuchName']);
  assert.equal(snapshot.records.atlases[0].width, 32);
  assert.equal(snapshot.records.symbols[0].type, 'function');
  assert.equal(runtimeLookup(snapshot, 'example', 'cvar', { clientVersion: '12.1.0.69587' }).entry.defaultValue, '1');
  assert.equal(runtimeLookup(snapshot, 'missing', 'cvar', { clientVersion: '12.1.0.69587' }).requested, true);
  assert.equal(runtimeLookup(snapshot, 'unrequested', 'cvar', { clientVersion: '12.1.0.69587' }).requested, false);
  assert.equal(runtimeLookup(snapshot, 'example', 'cvar', { clientVersion: '12.1.0.99999' }).available, false);
  assert.equal(runtimeLookup(snapshot, 'EXAMPLE_LOCALIZED', 'globalstring', { clientVersion: '12.1.0.69587' }, 'deDE').available, false);
});

test('empty collector arrays remain arrays and invalid requests fail', () => {
  const snapshot = runtimeSchema.parse(JSON.parse(collect('{cvars={}, atlases={}, symbols={}, globalStrings={}}')));
  assert.deepEqual(snapshot.records.atlases, []);
  assert.throws(() => collect('{cvars={"duplicate","duplicate"}, atlases={}, symbols={}, globalStrings={}}'), /duplicate/);
  assert.throws(() => collect('{cvars={}, atlases={}, symbols={}, globalStrings={"playerName"}}'), /uppercase/);
  assert.throws(() => collect('{cvars={[1]="first",[3]="third"}, atlases={}, symbols={}, globalStrings={}}'), /dense array/);
  assert.throws(() => collect('{cvars={name="hidden"}, atlases={}, symbols={}, globalStrings={}}'), /dense array/);
});

test('runtime import enforces the collector’s uppercase localized key format', () => {
  const snapshot = JSON.parse(collect('{cvars={}, atlases={}, symbols={}, globalStrings={"EXAMPLE_LOCALIZED"}}'));
  snapshot.requested.globalStrings[0] = 'example_localized';
  snapshot.records.globalStrings[0].name = 'example_localized';
  const parsed = runtimeSchema.safeParse(snapshot);
  assert.equal(parsed.success, false);
  assert.deepEqual(parsed.error.issues[0].path, ['requested', 'globalStrings']);
});

test('collector isolates unusable atlas geometry, malformed CVar flags and restricted text per resource', () => {
  const json = collect('{cvars={"example","badFlag"}, atlases={"example","partial","nonfinite","missing"}, symbols={}, globalStrings={"EXAMPLE_LOCALIZED","RESTRICTED_LOCALIZED"}}');
  const snapshot = runtimeSchema.parse(JSON.parse(json));
  assert.deepEqual(snapshot.records.atlases.map(({ name }) => name), ['example']);
  assert.deepEqual(snapshot.failed.atlases, ['partial', 'nonfinite']);
  assert.deepEqual(snapshot.missing.atlases, ['missing']);
  assert.deepEqual(snapshot.failed.globalStrings, ['RESTRICTED_LOCALIZED']);
  assert.ok(!json.includes('SIMULATED_RESTRICTED_TEXT'));
  assert.equal(snapshot.records.cvars[0].defaultValue, '1');
  assert.deepEqual(snapshot.failed.cvars, ['badFlag']);
});

test('Forever collector and runtime schema preserve channel identity and reject cross-channel observations', () => {
  const request = '{cvars={"example"}, atlases={}, symbols={}, globalStrings={}}';
  const snapshot = runtimeSchema.parse(JSON.parse(collect(request, '1.60.1', '69913', 16001, 18)));
  assert.equal(snapshot.source.channel, 'forever');
  assert.equal(snapshot.source.projectId, 18);
  const info = { channel: 'forever', clientVersion: '1.60.1.69913' };
  assert.equal(runtimeLookup(snapshot, 'example', 'cvar', info).entry.defaultValue, '1');
  assert.equal(runtimeLookup(snapshot, 'example', 'cvar', { ...info, channel: 'retail' }).available, false);
  assert.equal(runtimeSchema.safeParse({ ...snapshot, source: { ...snapshot.source, channel: 'retail' } }).success, false);
  assert.equal(runtimeSchema.safeParse({ ...snapshot, source: { ...snapshot.source, projectId: 1 } }).success, false);
  const retail = JSON.parse(collect(request));
  assert.equal(runtimeSchema.safeParse({ ...retail, source: { ...retail.source, projectId: 18 } }).success, false);
  assert.throws(() => collect(request, '1.60.1', '69913', 16001, 1), /supported Retail or Forever/);
  assert.throws(() => collect(request, '12.1.0', '69587', 120100, 18), /supported Retail or Forever/);
  assert.throws(() => collect(request, '1.15.9', '69722', 11509), /supported Retail or Forever/);
});

test('collector isolates overlong strings and preserves the importable boundary', () => {
  const snapshot = runtimeSchema.parse(JSON.parse(collect(
    '{cvars={"example","longDefault"}, atlases={}, symbols={}, globalStrings={"LIMIT_LOCALIZED","LONG_LOCALIZED","EXAMPLE_LOCALIZED"}}',
  )));
  assert.deepEqual(snapshot.records.cvars.map(({ name }) => name), ['example']);
  assert.deepEqual(snapshot.failed.cvars, ['longDefault']);
  assert.equal(snapshot.records.globalStrings[0].value.length, 65536);
  assert.equal(snapshot.records.globalStrings[1].name, 'EXAMPLE_LOCALIZED');
  assert.deepEqual(snapshot.failed.globalStrings, ['LONG_LOCALIZED']);
});

test('runtime snapshot path arrays reject blank entries before opening files', async () => {
  assert.deepEqual(await loadRuntimeSnapshots(), []);
  assert.deepEqual(await loadRuntimeSnapshots([]), []);
  for (const file of ['', ' ', undefined]) {
    await assert.rejects(loadRuntimeSnapshots([file]), /non-empty runtime snapshot path/);
  }
});

test('runtime JSON rejects current values, unrequested entries, duplicates and executable input', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wow-runtime-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'snapshot.json');
  const original = JSON.parse(collect('{cvars={"example"}, atlases={}, symbols={}, globalStrings={}}'));
  await writeFile(file, JSON.stringify(original));
  assert.equal((await loadRuntimeData(file)).source.locale, 'enUS');
  for (const mutate of [
    (s) => { s.records.cvars[0].value = 'user setting'; },
    (s) => { s.records.cvars[0].name = 'unrequested'; },
    (s) => { s.records.cvars.push(s.records.cvars[0]); },
    (s) => { s.failed.cvars.push('example'); },
    (s) => { s.records.cvars = []; },
  ]) {
    const invalid = structuredClone(original);
    mutate(invalid);
    await writeFile(file, JSON.stringify(invalid));
    await assert.rejects(loadRuntimeData(file), /documented schema/);
  }
  const invalidFile = path.join(directory, 'invalid-observation.json');
  await writeFile(invalidFile, 'return { doNotExecute = true }');
  await assert.rejects(loadRuntimeData(invalidFile), /data-only JSON/);
  await writeFile(file, JSON.stringify(original));
  await assert.rejects(loadRuntimeSnapshots([file, invalidFile]), (error) => {
    assert.ok(error.message.includes(invalidFile));
    assert.match(error.message, /data-only JSON/);
    assert.match(error.cause.message, /data-only JSON/);
    return true;
  });
});

test('snapshot import accepts a UTF-8 BOM and rejects invalid UTF-8 and oversized files', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wow-runtime-encoding-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'snapshot.json');
  const json = collect('{cvars={}, atlases={}, symbols={}, globalStrings={"EXAMPLE_LOCALIZED"}}');
  await writeFile(file, '\uFEFF' + json);
  const snapshot = await loadRuntimeData(file);
  assert.equal(snapshot.records.globalStrings[0].value, 'Count %d\n"quoted"\\path ä你好');
  const text = json.indexOf('你好');
  const invalid = Buffer.concat([Buffer.from(json.slice(0, text)), Buffer.from([0xff]), Buffer.from(json.slice(text + 2))]);
  await writeFile(file, invalid);
  await assert.rejects(loadRuntimeData(file), /valid UTF-8/);
  const limit = 10 * 1024 * 1024;
  const atLimit = Buffer.alloc(limit, 0x20);
  atLimit.write(json);
  await writeFile(file, atLimit);
  assert.equal((await loadRuntimeData(file)).source.locale, 'enUS');
  await writeFile(file, Buffer.concat([atLimit, Buffer.from(' ')]));
  await assert.rejects(loadRuntimeData(file), /10 MB limit/);
  await assert.rejects(loadRuntimeData(directory), /regular file/);
});

test('snapshot import rejects a POSIX FIFO without waiting for a writer', { skip: process.platform === 'win32', timeout: 10_000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wow-runtime-file-type-'));
  const fifo = path.join(directory, 'not-a-snapshot');
  const run = promisify(execFile);
  const runtime = new URL('../src/runtime-data.mjs', import.meta.url);
  try {
    await run('mkfifo', [fifo], { timeout: 2000 });
    await assert.rejects(run(process.execPath, ['--input-type=module', '-e',
      `import { loadRuntimeData } from ${JSON.stringify(runtime.href)}; await loadRuntimeData(process.argv[1]);`, fifo,
    ], { timeout: 3000 }), (error) => {
      assert.equal(error.killed, false, 'snapshot reader should reject the file type before the timeout');
      assert.match(error.stderr, /Runtime snapshot must be a regular file/);
      return true;
    });
  } finally {
    await unlink(fifo).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  }
});

for (const channel of ['retail', 'forever']) test(`${channel} CLI serves a collector snapshot over MCP with build and locale gates`, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wow-runtime-stdio-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'snapshot.json');
  const manifest = JSON.parse(await readFile(channelManifest(channel), 'utf8'));
  const current = manifest.versions.find((entry) => entry.version === manifest.default);
  const snapshot = collectForCatalog('{cvars={"example","missing","failed"}, atlases={}, symbols={}, globalStrings={"EXAMPLE_LOCALIZED"}}', current, channel);
  await writeFile(file, JSON.stringify(snapshot));
  const client = new Client({ name: 'runtime-integration', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: ['src/cli.mjs', '--channel', channel, '--runtime-data', file], cwd: process.cwd(), stderr: 'pipe' });
  try {
    await client.connect(transport);
    const query = async (args) => {
      const result = await client.callTool({ name: 'lookup_runtime_resource', arguments: args });
      assert.ok(!result.isError);
      return JSON.parse(result.content[0].text.split('\n\n')[1]);
    };
    assert.equal((await query({ name: 'example', kind: 'cvar', version: current.version })).entry.defaultValue, '1');
    assert.equal((await query({ name: 'missing', kind: 'cvar', version: current.version })).missing, true);
    assert.equal((await query({ name: 'failed', kind: 'cvar', version: current.version })).failed, true);
    if (channel === 'retail') assert.equal((await query({ name: 'example', kind: 'cvar', version: '10.0.0' })).available, false);
    assert.equal((await query({ name: 'EXAMPLE_LOCALIZED', kind: 'globalstring', version: current.version, locale: 'deDE' })).available, false);
  } finally { await client.close(); }
});

test('one MCP process routes multiple runtime files by channel/build and requires a locale when ambiguous', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wow-multi-runtime-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const files = [];
  const entries = {};
  for (const channel of ['retail', 'forever']) {
    const manifest = JSON.parse(await readFile(channelManifest(channel), 'utf8'));
    const current = manifest.versions.find((entry) => entry.version === manifest.default);
    entries[channel] = { ...current, channel };
    const snapshot = collectForCatalog('{cvars={"example"}, atlases={}, symbols={}, globalStrings={}}', current, channel);
    snapshot.records.cvars[0].defaultValue = channel;
    const file = path.join(directory, channel + '.json');
    await writeFile(file, JSON.stringify(snapshot));
    files.push(file);
  }
  const snapshots = await loadRuntimeSnapshots(files);
  assert.equal(runtimeLookup(snapshots, 'example', 'cvar', entries.retail).entry.defaultValue, 'retail');
  assert.equal(runtimeLookup(snapshots, 'example', 'cvar', entries.forever).entry.defaultValue, 'forever');
  assert.equal(runtimeLookup(snapshots, 'example', 'cvar', { ...entries.forever, clientVersion: '1.60.1.1' }).available, false);
  await assert.rejects(loadRuntimeSnapshots([files[0], files[0]]), /Duplicate runtime snapshot/);
  const german = structuredClone(snapshots[1]);
  german.source.locale = 'deDE';
  german.records.cvars[0].defaultValue = 'forever-de';
  const germanFile = path.join(directory, 'forever-de.json');
  await writeFile(germanFile, JSON.stringify(german));
  files.push(germanFile);
  const localized = await loadRuntimeSnapshots(files);
  assert.match(runtimeLookup(localized, 'example', 'cvar', entries.forever).reason, /Specify locale/);
  assert.deepEqual(runtimeLookup(localized, 'example', 'cvar', entries.forever).availableLocales, ['deDE', 'enUS']);
  assert.deepEqual(runtimeLookup(localized, 'example', 'cvar', entries.forever, 'frFR').availableLocales, ['deDE', 'enUS']);
  assert.equal(runtimeLookup(localized, 'example', 'cvar', entries.forever, 'deDE').entry.defaultValue, 'forever-de');
  const client = new Client({ name: 'multi-runtime-integration', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: ['src/cli.mjs', ...files.flatMap((file) => ['--runtime-data', file])], cwd: process.cwd(), stderr: 'pipe' }));
    const query = async (channel, locale) => {
      const result = await client.callTool({ name: 'lookup_runtime_resource', arguments: {
        name: 'example', kind: 'cvar', channel, version: entries[channel].clientVersion, ...(locale ? { locale } : {}),
      } });
      assert.ok(!result.isError);
      return JSON.parse(result.content[0].text.split('\n\n')[1]);
    };
    const [retailResult, foreverResult] = await Promise.all([query('retail'), query('forever', 'enUS')]);
    assert.equal(retailResult.entry.defaultValue, 'retail');
    assert.equal(foreverResult.entry.defaultValue, 'forever');
    assert.equal((await query('forever')).available, false);
    assert.deepEqual((await query('forever')).availableLocales, ['deDE', 'enUS']);
    assert.equal((await query('forever', 'deDE')).entry.defaultValue, 'forever-de');
    assert.equal((await query('forever', 'frFR')).available, false);
  } finally { await client.close(); }
});
