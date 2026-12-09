import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { extractFrameXmlResources, parseResourceLua, parseResourceXml } from '../scripts/lib/framexml-resources.mjs';
import { extractDataset } from '../scripts/lib/extract-dataset.mjs';
import { normalizeSourceEscapes } from '../scripts/lib/lua-doc-parser.mjs';
import { loadCatalog, WowApiStore } from '../src/data-store.mjs';
import { formatMatches, formatResources } from '../src/formatters.mjs';
import { compareApi, apiHistory } from '../src/version-tools.mjs';

test('extracts Lua definitions and references without inventing signatures or exposing locals', () => {
  const source = '\uFEFF' + [
    'local PrivateMixin = {}',
    'function PrivateMixin:Hidden() end',
    'PublicMixin = CreateFromMixins{ParentMixin}',
    'function PublicMixin:Init(value, ...) local hidden = value; return hidden end',
    'OtherMixin = Mixin({}, ParentMixin)',
    'GlobalFunction = function(value) return value end',
    'local CreateFrame = function() end',
    'CreateFrame()',
    'CreateFont("MyFont")',
    'C_CVar.GetCVar("testCvar")',
    'local texture = {}; texture:SetAtlas("test-atlas")',
    'while true do break; end',
    'TextSizeManager = CreateFromMixins(TextSizeManagerBase)',
    'QueueUpdater = Mixin(CreateFrame("FRAME"), QueueUpdaterMixin)',
  ].join('\n');
  const entries = parseResourceLua(source, 'fixture.lua');
  assert.ok(!entries.some((entry) => entry.name.startsWith('PrivateMixin')));
  assert.ok(!entries.some((entry) => entry.name === 'CreateFrame'));
  assert.deepEqual(entries.find((entry) => entry.name === 'PublicMixin' && entry.metadata.parents)?.metadata.parents, ['ParentMixin']);
  assert.deepEqual(entries.find((entry) => entry.name === 'OtherMixin')?.metadata.parents, ['ParentMixin']);
  const method = entries.find((entry) => entry.name === 'PublicMixin:Init');
  assert.deepEqual(method.metadata.parameters, ['value', '...']);
  assert.equal(method.metadata.signatureComplete, false);
  assert.equal(method.sourceLine, 4);
  assert.equal(entries.find((entry) => entry.name === 'GlobalFunction').sourceKind, 'framexml-definition');
  const reference = entries.find((entry) => entry.name === 'CreateFont');
  assert.equal(reference.sourceKind, 'framexml-reference');
  assert.equal(reference.metadata.parameters, undefined);
  assert.ok(entries.some((entry) => entry.kind === 'cvar' && entry.name === 'testCvar'));
  assert.ok(entries.some((entry) => entry.kind === 'atlas' && entry.name === 'test-atlas'));
  assert.deepEqual(entries.find((entry) => entry.kind === 'mixin' && entry.name === 'TextSizeManager').metadata.parents, ['TextSizeManagerBase']);
  assert.equal(entries.find((entry) => entry.name === 'QueueUpdater' && entry.sourceKind === 'framexml-definition').metadata.mixinApplication, true);
});

test('indexes exact enum member uses from FrameXML without declaring their values', () => {
  const source = [
    'local live = Enum.GameMode.WoWHack',
    'local Enum = { GameMode = { Fake = 42 } }',
    'local shadowed = Enum.GameMode.Fake',
    '-- Enum.GameMode.Comment',
    'local inert = "Enum.GameMode.String"',
  ].join('\n');
  const matches = parseResourceLua(source, 'Fixture.lua').filter(entry => entry.name.startsWith('Enum.'));
  assert.deepEqual(matches, [{
    name: 'Enum.GameMode.WoWHack', kind: 'symbol', sourceKind: 'framexml-reference',
    sourceLine: 1, metadata: {},
  }]);
});

test('accepts legacy escapes with modern statements without rewriting comments or long strings', () => {
  const source = String.raw`-- "leave\|comment"
local long = [=[leave\|long]=]
local quoted = "leave\\|literal"
while true do break; end
SetCVar("test\|name", "x")`;
  assert.ok(normalizeSourceEscapes(source).includes(String.raw`[=[leave\|long]=]`));
  assert.ok(normalizeSourceEscapes(source).includes(String.raw`-- "leave\|comment"`));
  assert.ok(normalizeSourceEscapes(source).includes(String.raw`"leave\\|literal"`));
  assert.ok(parseResourceLua(source, 'legacy.lua').some((entry) => entry.kind === 'cvar' && entry.name === 'test|name'));
});

test('keeps nested XML templates, dynamic children, and client conditions distinct', () => {
  const source = [
    '<Ui>',
    '<!-- <Frame name="NotAFrame"/> -->',
    '<Frame name="Outer" virtual="true" inherits="Base, Second" mixin="OuterMixin">',
    '<Frames><Frame name="$parentChild"><Frame name="Nested"/></Frame></Frames>',
    '</Frame>',
    '<Frame name="Concrete"/>',
    '<Frame name="ClassicOnly" allowLoadGameType="classic"/>',
    "<Frame name='RetailOnly' allowLoadGameType='mainline'/>",
    '<Script file="Code.lua"/>',
    '</Ui>',
  ].join('\n');
  const { entries, includes } = parseResourceXml(source);
  assert.deepEqual(entries.map((entry) => entry.name), ['Outer', '$parentChild', 'Nested', 'Concrete', 'RetailOnly']);
  assert.equal(entries[0].kind, 'template');
  assert.deepEqual(entries[0].metadata.inheritedTemplates, ['Base', 'Second']);
  assert.deepEqual(entries[0].metadata.mixins, ['OuterMixin']);
  assert.equal(entries[1].metadata.namePattern, true);
  assert.equal(entries[2].metadata.templateChild, true);
  assert.equal(entries[3].metadata.templateChild, false);
  assert.deepEqual(includes, ['Code.lua']);
  assert.throws(() => parseResourceXml('<Ui><Frame></Ui>'), /Unbalanced XML/);
});

test('selects mainline TOCs and resolves both source include conventions deterministically', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-resources-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const addon = path.join(root, 'Interface', 'AddOns', 'Example');
  await mkdir(path.join(addon, 'Mainline'), { recursive: true });
  const files = {
    'Example.toc': 'MissingDefault.lua',
    'Example_Classic.toc': 'MissingClassic.lua',
    'Example_Mainline.toc': [
      '## AllowLoadGameType: mainline',
      '[Family]/UI.xml',
      'MissingClassic.lua [AllowLoadGameType classic]',
      'MissingExcluded.lua [ExcludeLoadGameType standard]',
      '[Game].lua',
    ].join('\n'),
    'Mainline/UI.xml': '<Ui><Script file="SIBLING.lua"/><Script file="mainline/RootRelative.lua"/><Frame name="ExampleTemplate" virtual="true"/></Ui>',
    'Mainline/Sibling.lua': 'function PublicFunction() end',
    'Mainline/RootRelative.lua': 'ExampleMixin = {}',
    'Standard.lua': 'CreateFont("ExampleFont")',
  };
  for (const [name, contents] of Object.entries(files)) await writeFile(path.join(addon, name), contents);
  const tocs = Object.keys(files).filter((name) => name.endsWith('.toc')).map((name) => path.join(addon, name));
  for (const name of ['GlueBase', 'Glue']) {
    const directory = path.join(root, 'Interface', 'AddOns', name);
    await mkdir(directory);
    const toc = path.join(directory, name + '.toc');
    await writeFile(toc, '## AllowLoad: Glue');
    tocs.push(toc);
  }
  const first = await extractFrameXmlResources(root, tocs);
  assert.deepEqual(first, await extractFrameXmlResources(root, [...tocs].reverse()));
  assert.deepEqual(first.coverage.excludedAddOns, ['Interface/AddOns/Glue/Glue.toc', 'Interface/AddOns/GlueBase/GlueBase.toc']);
  assert.equal(first.coverage.files, 4);
  assert.equal(first.counts.template, 1);
  assert.ok(first.entries.some((entry) => entry.name === 'ExampleMixin'));
  assert.ok(first.entries.some((entry) => entry.sourceFile === 'Interface/AddOns/Example/Mainline/Sibling.lua'));
  assert.ok(first.entries.every((entry) => entry.addon === 'Example'));
  await writeFile(path.join(addon, 'Standard.lua'), 'function Broken(');
  await writeFile(path.join(addon, 'Mainline/UI.xml'), '<Ui><Script file="Missing.lua"/></Ui>');
  await assert.rejects(extractFrameXmlResources(root, tocs), /Missing source include/);
  const partial = await extractFrameXmlResources(root, tocs, { allowPartial: true });
  assert.equal(partial.coverage.status, 'partial');
  assert.equal(partial.coverage.issues.length, 2);
  assert.ok(partial.coverage.issues.some((issue) => issue.message.includes('Missing.lua')));
});

test('honors TOC colons and whitespace in header and inline load conditions for both channels', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-conditional-toc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tocs = [];
  const addOns = {
    Shared: {
      'Shared.toc': [
        '## AllowLoadGameType : mainline',
        'Retail.lua [AllowLoadGameType: standard]',
        'Forever.lua [AllowLoadGameType:camelot]',
        'Unlisted.lua [ExcludeLoadGameType : standard, camelot]',
        'Glue.lua [AllowLoad: Glue]',
      ].join('\n'),
      'Retail.lua': 'function RetailOnly() end',
      'Forever.lua': 'function ForeverOnly() end',
    },
    Menu: { 'Menu.toc': '\uFEFF## ExcludeLoadGameType \t: mainline\nMissing.lua' },
  };
  for (const [name, files] of Object.entries(addOns)) {
    const addon = path.join(root, 'Interface', 'AddOns', name);
    await mkdir(addon, { recursive: true });
    for (const [file, contents] of Object.entries(files)) await writeFile(path.join(addon, file), contents);
    tocs.push(path.join(addon, `${name}.toc`));
  }
  for (const [channel, expected] of [['retail', 'RetailOnly'], ['forever', 'ForeverOnly']]) {
    const resources = await extractFrameXmlResources(root, tocs, { channel });
    assert.equal(resources.coverage.status, 'complete');
    assert.deepEqual(resources.coverage.excludedAddOns, ['Interface/AddOns/Menu/Menu.toc']);
    assert.deepEqual(resources.entries.filter(({ sourceKind }) => sourceKind === 'framexml-definition')
      .map(({ name }) => name), [expected]);
  }
});

test('indexes includes with uppercase Lua and XML extensions', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-uppercase-include-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const addon = path.join(root, 'Interface', 'AddOns', 'Example');
  const toc = path.join(addon, 'Example.toc');
  await mkdir(addon, { recursive: true });
  await writeFile(toc, 'Entry.XML\n');
  await writeFile(path.join(addon, 'Entry.XML'), '<Ui><Script file="Code.LUA"/><Frame name="UpperFrame"/></Ui>');
  await writeFile(path.join(addon, 'Code.LUA'), 'function UpperMethod() end');
  const resources = await extractFrameXmlResources(root, [toc]);
  assert.equal(resources.coverage.status, 'complete');
  assert.equal(resources.coverage.files, 2);
  assert.equal(resources.coverage.parsedFiles, 2);
  assert.ok(resources.entries.some(({ name }) => name === 'UpperFrame'));
  assert.ok(resources.entries.some(({ name }) => name === 'UpperMethod'));
});

test('partial resources report invalid include path types and continue through the remaining files', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-invalid-include-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const addon = path.join(root, 'Interface', 'AddOns', 'Example');
  const toc = path.join(addon, 'Example.toc');
  await mkdir(path.join(addon, 'WrongType.lua'), { recursive: true });
  await writeFile(toc, 'PlainFile/Subfile.lua\nWrongType.lua\nRealFile.lua\n');
  await writeFile(path.join(addon, 'PlainFile'), 'Not a directory');
  await writeFile(path.join(addon, 'RealFile.lua'), 'function StillIndexed() end');
  await assert.rejects(extractFrameXmlResources(root, [toc]), /Missing source include: .*PlainFile\/Subfile.lua/);
  const partial = await extractFrameXmlResources(root, [toc], { allowPartial: true });
  assert.equal(partial.coverage.status, 'partial');
  assert.deepEqual(partial.coverage.issues.map(({ message }) => message), [
    'Missing source include: Interface/AddOns/Example/Example.toc -> PlainFile/Subfile.lua',
    'Source include is not a file: Interface/AddOns/Example/WrongType.lua',
  ]);
  assert.equal(partial.coverage.parsedFiles, 1);
  assert.ok(partial.entries.some(({ name }) => name === 'StillIndexed'));
});

test('expands regional text locale paths without dropping the TOC placeholder', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-locale-toc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const addon = path.join(root, 'Interface', 'AddOns', 'Example');
  for (const locale of ['enUS', 'frFR']) {
    await mkdir(path.join(addon, locale), { recursive: true });
    await writeFile(path.join(addon, locale, 'LoadLocale.lua'), `function Load_${locale}() end`);
  }
  const toc = path.join(addon, 'Example.toc');
  await writeFile(toc, String.raw`[RegionalTextLocale]\LoadLocale.lua [AllowLoadGameType mainline]`);
  const resources = await extractFrameXmlResources(root, [toc]);
  assert.equal(resources.coverage.status, 'complete');
  assert.deepEqual(resources.entries.filter(({ sourceKind }) => sourceKind === 'framexml-definition')
    .map(({ name }) => name), ['Load_enUS', 'Load_frFR']);
});

test('resource lookup reports coverage and pagination without contaminating API contracts', async () => {
  const catalog = await loadCatalog();
  const store = await catalog.store();
  assert.equal(store.dataset.resources, undefined);
  assert.equal(catalog.resourceCache.size, 0);
  const mode = await catalog.lookupResources('Enum.GameMode.WoWHack', { kind: 'symbol', exact: true });
  const modeUse = mode.entries.find(({ sourceFile }) => sourceFile.endsWith('/GameRulesUtil.lua'));
  assert.equal(modeUse?.sourceKind, 'framexml-reference');
  assert.ok(modeUse.sourceLine > 0);
  assert.match(formatResources(mode, catalog.entry()), /GameRulesUtil\.lua#L\d+/);
  assert.ok(mode.entries.filter(({ sourceFile }) => sourceFile.endsWith('/GameRulesUtil.lua')).length > 1);
  const template = await catalog.lookupResources('SecureActionButtonTemplate', { kind: 'template', exact: true });
  assert.equal(template.available, true);
  assert.deepEqual(template.entries[0].metadata.inheritedTemplates, ['SecureFrameTemplate']);
  assert.equal(store.lookup('SecureActionButtonTemplate').length, 0);
  const references = await catalog.lookupResources('CreateFrame', { exact: true, limit: 1 });
  assert.equal(references.entries[0].sourceKind, 'framexml-reference');
  assert.equal(references.nextOffset, 1);
  const next = await catalog.lookupResources('CreateFrame', { exact: true, limit: 1, offset: 1 });
  assert.notDeepEqual(next.entries, references.entries);
  assert.equal(next.total, references.total);
  assert.ok(formatResources(references, catalog.entry()).includes('/blob/' + catalog.entry().commit + '/'));
  const old = new WowApiStore({ ...store.dataset, resources: undefined });
  assert.equal(old.resources('CreateFrame').available, false);
  assert.match(formatResources(old.resources('CreateFrame'), catalog.entry('10.0.0')), /not collected/);
});

test('intrinsic widget methods defer to matching generated Blizzard contracts', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-intrinsic-method-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const addons = path.join(root, 'Interface', 'AddOns');
  const documentation = path.join(addons, 'Blizzard_APIDocumentationGenerated');
  const intrinsic = path.join(addons, 'SyntheticWidget');
  await mkdir(documentation, { recursive: true });
  await mkdir(intrinsic);
  await writeFile(path.join(documentation, 'Widget.lua'), `
    local Widget = {
      Name = "ExampleFrame", Type = "ScriptObject",
      Functions = {{ Name = "GetValue", Type = "Function", Returns = {{ Name = "value", Type = "number" }} }},
    }
  `);
  await writeFile(path.join(intrinsic, 'Widget.xml'),
    '<Ui><Frame name="ExampleFrame" intrinsic="true"><Mixins><Mixin key="ExamplePublicMixin"/></Mixins></Frame></Ui>');
  await writeFile(path.join(intrinsic, 'Widget.lua'), `
    function ExamplePublicMixin:GetValue() end
    function ExamplePublicMixin:GetOther() end
  `);

  const dataset = await extractDataset(root, { channel: 'retail' }, { includeResources: false });
  const value = dataset.functions.find((method) => method.fullName === 'ExampleFrame:GetValue');
  assert.equal(value.sourceKind, 'blizzard-documentation');
  assert.deepEqual(value.returns, [{ Name: 'value', Type: 'number' }]);
  assert.equal(dataset.functions.find((method) => method.fullName === 'ExampleFrame:GetOther').sourceKind, 'framexml');
  assert.deepEqual(dataset.widgets[0].methods, dataset.functions);
});

test('exact API identity wins over short names and migration tools never substitute a namespaced API', async () => {
  const catalog = await loadCatalog();
  const store = await catalog.store();
  assert.ok(store.lookup('GetTime').every(({ entry }) => entry.fullName === 'GetTime'));
  const short = store.lookup('CreateFrame');
  assert.equal(short[0].entry.fullName, 'C_PingSecure.CreateFrame');
  assert.equal(short[0].matchType, 'short-name');
  assert.match(formatMatches(short, catalog.entry()), /do not establish that a global/);
  assert.deepEqual(store.lookup('CreateFrame', 'function', { allowShortNames: false }), []);
  assert.equal((await compareApi(catalog, 'CreateFrame', '12.0.7', '12.1.0', 'function')).comparisons.length, 0);
  assert.ok((await apiHistory(catalog, 'CreateFrame', { kind: 'function' })).transitions.every((entry) => entry.matches.length === 0));
  assert.equal(store.lookup('Frame:SetScript', 'function', { allowShortNames: false })[0].entry.fullName, 'ScriptRegion:SetScript');
});
