import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadCatalog, WowApiStore } from '../src/data-store.mjs';
import { intrinsicMixinEvidence } from '../src/intrinsic-mixin-evidence.mjs';
import { createServer } from '../src/server.mjs';

for (const channel of ['retail', 'forever']) test(`every ${channel} resource archive matches its API snapshot and reports exact coverage`, async () => {
  const catalog = await loadCatalog(undefined, { channel });
  for (const entry of catalog.listVersions()) {
    assert.ok(entry.resourceFile, entry.version);
    const archive = await readFile(catalog.datasetPath({ file: entry.resourceFile }));
    assert.equal(archive[9], 0x0a);
    const { source, resources } = JSON.parse(gunzipSync(archive));
    assert.equal(source.commit, entry.commit);
    assert.equal(source.version, entry.clientVersion);
    assert.equal(source.channel ?? 'retail', channel);
    assert.deepEqual(resources.counts, entry.resourceCounts);
    assert.equal(resources.coverage.status, entry.resourceCoverage);
    assert.equal(resources.coverage.issues.length === 0, entry.resourceCoverage === 'complete');
    assert.ok(resources.coverage.parsedFiles <= resources.coverage.files);
    for (const [kind, count] of Object.entries(resources.counts)) {
      assert.equal(new Set(resources.entries.filter((e) => e.kind === kind).map((e) => e.name)).size, count);
    }
  }
});

test('resource lookups stay separate from API loading and bound historical resource memory', async () => {
  const catalog = await loadCatalog();
  assert.equal(catalog.cache.size, 0);
  const oldest = await catalog.lookupResources('BackdropTemplate', { version: '10.0.0', kind: 'template', exact: true });
  assert.equal(oldest.available, true);
  assert.ok(oldest.entries.length > 0);
  assert.equal(oldest.coverage.status, 'partial');
  await catalog.lookupResources('CooldownFrameTemplate', { version: '11.0.0' });
  await catalog.lookupResources('BackdropTemplate', { version: '12.1.0' });
  assert.equal(catalog.resourceCache.size, 2);
  assert.equal(catalog.cache.size, 0);
  assert.equal(catalog.resourceCache.has('10.0.0'), false);
});

test('returns resource results with caching disabled and paginates consistently', async () => {
  const catalog = await loadCatalog(undefined, { cacheSize: 0 });
  const options = { kind: 'symbol', limit: 2 };
  const [first, second] = await Promise.all([
    catalog.lookupResources('CreateFrame', options),
    catalog.lookupResources('CreateFrame', { ...options, offset: 2 }),
  ]);
  assert.equal(first.available, true);
  assert.ok(first.total > 4);
  assert.equal(first.total, second.total);
  assert.equal(first.nextOffset, 2);
  assert.equal(second.nextOffset, 4);
  const combined = await catalog.lookupResources('CreateFrame', { ...options, limit: 4 });
  assert.deepEqual(combined.entries, [...first.entries, ...second.entries]);
  assert.equal(catalog.resourceCache.size, 0);
  assert.equal(catalog.cache.size, 0);
});

test('resource pages preserve exact, prefix and fragment ranks across page boundaries', () => {
  const entries = [
    ['OtherWidget', 'framexml-definition', 7],
    ['WidgetChild', 'framexml-reference', 8],
    ['Widget', 'framexml-reference', 1],
    ['Widget', 'framexml-definition', 2],
    ['WidgetParent', 'framexml-definition', 6],
    ['Widget', 'framexml-definition', 3],
  ].map(([name, sourceKind, sourceLine]) => ({ name, sourceKind, sourceLine, sourceFile: 'example.lua', kind: 'symbol' }));
  const store = new WowApiStore({ resources: { entries } });
  const pages = [0, 2, 4, 6].map((offset) => store.resources(' Widget ', { limit: 2, offset }));
  assert.deepEqual(pages.map((page) => page.entries.map((entry) => entry.sourceLine)), [[2, 3], [1, 6], [8, 7], []]);
  assert.deepEqual(pages.map((page) => page.nextOffset), [2, 4, null, null]);
  assert.ok(pages.every((page) => page.total === entries.length));
  assert.deepEqual(store.resources('widget', { exact: true }).entries.map((entry) => entry.sourceLine), [2, 3, 1]);
});

test('intrinsic widget lookup links public XML mixin and method definitions separately in both channels', async (t) => {
  const { server, catalogs } = await createServer({ runtimeDataPath: [] });
  const client = new Client({ name: 'widget-source-evidence-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  for (const [channel, catalog] of catalogs) {
    const { clientVersion: version, commit } = catalog.entry();
    const lookup = async (name, include_inherited = false) => {
      const { content, isError } = await client.callTool({ name: 'get_widget_methods',
        arguments: { name, channel, version, include_inherited } });
      assert.ok(!isError, content[0]?.text);
      return content[0].text;
    };
    for (const includeInherited of [false, true]) {
      const dropdown = await lookup('DropdownButton', includeInherited);
      assert.match(dropdown, /### FrameXML mixin evidence/);
      assert.ok(dropdown.includes(`/blob/${commit}/Interface/AddOns/Blizzard_Menu/DropdownButton.xml#L3`));
      assert.match(dropdown, /SetupMenu: .*DropdownButton\.lua#L\d+/);
      assert.doesNotMatch(dropdown, /DropdownButton:SetupMenu\(/);
    }
    const scrolling = await lookup('ScrollingMessageFrame');
    assert.match(scrolling, /ScrollingMessageFrameMixin/);
    assert.doesNotMatch(scrolling, /ScrollingMessageFrameSecureMixin/);
    assert.doesNotMatch(await lookup('Slider'), /FrameXML mixin evidence/);
  }
});

test('intrinsic mixin evidence distinguishes missing, incomplete, and unreadable source results', async () => {
  const info = { clientVersion: '12.1.7.71263' };
  const widget = { name: 'DropdownButton', kind: 'Intrinsic', sourceFile: 'Exact.xml', methods: [] };
  const otherBinding = { sourceKind: 'framexml-declaration', name: widget.name, sourceFile: 'Other.xml',
    metadata: { intrinsic: 'true', mixin: 'OtherMixin' } };
  const unavailable = await intrinsicMixinEvidence({ lookupResources: async () => ({ available: false }) }, info, widget);
  assert.match(unavailable, /No source archive is available/);
  const wrongDeclaration = await intrinsicMixinEvidence({
    lookupResources: async () => ({ available: true, coverage: { status: 'partial' }, entries: [otherBinding] }),
  }, info, widget);
  assert.match(wrongDeclaration, /No ordinary XML mixin binding was found.*Coverage: partial/);
  assert.doesNotMatch(wrongDeclaration, /OtherMixin/);
  const unreadable = await intrinsicMixinEvidence({
    lookupResources: async () => { throw new Error('injected read failure'); },
  }, info, widget);
  assert.match(unreadable, /source archive could not be read or validated/);
});
