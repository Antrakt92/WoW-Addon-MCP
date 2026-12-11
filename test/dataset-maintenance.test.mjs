import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractDataset } from '../scripts/lib/extract-dataset.mjs';
import { refreshSourceCheckout } from '../scripts/update-data.mjs';

async function tempDirectory(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wow-dataset-maintenance-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim();
}

function commit(directory, subject) {
  git(directory, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', subject);
  return git(directory, 'rev-parse', 'HEAD');
}

test('refresh advances to fetched history and rejects a local-ahead branch', async (t) => {
  const directory = await tempDirectory(t);
  const upstream = path.join(directory, 'upstream');
  const source = path.join(directory, 'source');
  const origin = pathToFileURL(upstream).href;
  await mkdir(upstream);
  git(upstream, 'init', '--quiet', '--initial-branch=live');
  const first = commit(upstream, 'Initial upstream commit');

  refreshSourceCheckout(source, 'live', origin);
  assert.equal(git(source, 'rev-parse', 'HEAD'), first);
  const second = commit(upstream, 'New upstream commit');
  refreshSourceCheckout(source, 'live', origin);
  assert.equal(git(source, 'rev-parse', 'HEAD'), second);

  const local = commit(source, 'Local-only commit');
  assert.throws(() => refreshSourceCheckout(source, 'live', origin), /does not match the fetched live commit/);
  assert.equal(git(source, 'rev-parse', 'HEAD'), local);
  assert.equal(git(source, 'status', '--porcelain'), '');
});

test('refresh validates exact-build selectors before accessing Git', async (t) => {
  const emptyInstall = await tempDirectory(t);
  const script = new URL('../scripts/update-data.mjs', import.meta.url);
  const invoke = (...args) => spawnSync(process.execPath,
    [fileURLToPath(script), ...args],
    { cwd: emptyInstall, encoding: 'utf8', env: { ...process.env, WOW_INSTALL_ROOT: emptyInstall } });
  for (const [args, diagnostic] of [
    [['--client-version', '12.1.7'], /requires a full retail client version/],
    [['--channel', 'forever', '--client-version', '12.1.7.71240'], /requires a full forever client version/],
    [['--match-installed', '--client-version', '12.1.7.71240'], /Choose --match-installed or --client-version/],
    [['--match-installed'], /Could not identify the installed retail build/],
  ]) {
    const result = invoke(...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, diagnostic);
    assert.doesNotMatch(result.stderr, /Cloning|FETCH_HEAD/);
  }
});

test('API and resource extraction keep the catalog order under a different host collation', async (t) => {
  const source = await tempDirectory(t);
  const generated = path.join(source, 'Interface', 'AddOns', 'Blizzard_APIDocumentationGenerated');
  const addon = path.join(source, 'Interface', 'AddOns', 'Example');
  await mkdir(generated, { recursive: true });
  await mkdir(addon, { recursive: true });
  await writeFile(path.join(generated, 'Example.lua'), `
    local Example = {
      Name = "Example",
      Functions = {{ Name = "ZItem" }, { Name = "ÖItem" }},
    }
  `);
  await writeFile(path.join(addon, 'Example.toc'), 'Example.xml\n');
  await writeFile(path.join(addon, 'Example.xml'), '<Ui><Frame name="ZItem"/><Frame name="ÖItem"/></Ui>');

  const entrypoint = new URL('../scripts/lib/extract-dataset.mjs', import.meta.url);
  const script = `
    // Windows Node does not take its default ICU locale from LC_ALL.
    const defaultCompare = String.prototype.localeCompare;
    String.prototype.localeCompare = function (other, locale = 'sv-SE', options) {
      return defaultCompare.call(this, other, locale, options);
    };
    const DefaultCollator = Intl.Collator;
    Intl.Collator = class extends DefaultCollator {
      constructor(locale = 'sv-SE', options) { super(locale, options); }
    };
    const { extractDataset } = await import(${JSON.stringify(entrypoint.href)});
    const snapshot = await extractDataset(process.argv[1], {});
    console.log(JSON.stringify({
      api: snapshot.functions.map((entry) => entry.name),
      resources: snapshot.resources.entries.map((entry) => entry.name),
    }));
  `;
  const extracted = JSON.parse(execFileSync(process.execPath,
    ['--input-type=module', '--eval', script, source], { encoding: 'utf8' }));
  assert.deepEqual(extracted, { api: ['ÖItem', 'ZItem'], resources: ['ÖItem', 'ZItem'] });
});

test('intrinsic extraction ignores inert XML and keeps mixin methods with their own frame', async (t) => {
  const source = await tempDirectory(t);
  const addons = path.join(source, 'Interface', 'AddOns');
  const generated = path.join(addons, 'Blizzard_APIDocumentationGenerated');
  const addon = path.join(addons, 'Fixture');
  await mkdir(generated, { recursive: true });
  await mkdir(addon);
  await writeFile(path.join(generated, 'Fixture.lua'), 'local Fixture = { Name = "Fixture", Functions = {} }');
  await writeFile(path.join(addon, 'Fixture.lua'), [
    'function CommentedMixin:Commented() end',
    'function ChildMixin:Child() end',
    'function ActiveMixin:Live() end',
    'function PrivateMixin:Private() end',
  ].join('\n'));
  await writeFile(path.join(addon, 'Fixture.xml'), [
    '<Ui>',
    '<!-- <Frame name="RemovedIntrinsic" intrinsic="true"><Mixins><Mixin key="CommentedMixin"/></Mixins></Frame> -->',
    '<![CDATA[<Frame name="InertIntrinsic" intrinsic="true"/>]]>',
    '<Frame name="EmptyIntrinsic" intrinsic="true"/>',
    "<Frame name='ActiveIntrinsic' tooltip='1 > 0' intrinsic='true'>",
    '<Frames><Frame name="ChildIntrinsic" intrinsic="true"><Mixins><Mixin key="ChildMixin"/></Mixins></Frame></Frames>',
    '<Mixins><Mixin key="ActiveMixin" source="secure" targetPartition="public"/><Mixin key="PrivateMixin" source="secure"/></Mixins>',
    '</Frame>',
    '</Ui>',
  ].join('\n'));

  const snapshot = await extractDataset(source, {}, { includeResources: false });
  assert.deepEqual(snapshot.widgets.map((widget) => [widget.name, widget.methods.map((method) => method.name)]), [
    ['ActiveIntrinsic', ['Live']],
    ['ChildIntrinsic', ['Child']],
    ['EmptyIntrinsic', []],
  ]);
});

test('intrinsic mixins use portable path precedence across directory enumeration orders', async (t) => {
  const source = await tempDirectory(t);
  const addons = path.join(source, 'Interface', 'AddOns');
  const generated = path.join(addons, 'Blizzard_APIDocumentationGenerated');
  await mkdir(generated, { recursive: true });
  await writeFile(path.join(generated, 'Example.lua'), 'local Example = { Functions = {} }');
  for (const [name, methods] of [['Alpha', { 'A/Nested': 'first', AZ: 'second' }], ['AlphaZ', { Example: 'third' }]]) {
    const addon = path.join(addons, name);
    await mkdir(addon, { recursive: true });
    await writeFile(path.join(addon, name + '.xml'),
      `<Ui><Button name="${name}Button" intrinsic="true"><Mixins><Mixin key="ExampleMixin"/></Mixins></Button></Ui>`);
    for (const [file, argument] of Object.entries(methods)) {
      const methodFile = path.join(addon, file + '.lua');
      await mkdir(path.dirname(methodFile), { recursive: true });
      await writeFile(methodFile, `function ExampleMixin:Sample(${argument}) end`);
    }
  }

  const entrypoint = new URL('../scripts/lib/extract-dataset.mjs', import.meta.url);
  const script = `
    import { strict as assert } from 'node:assert';
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';

    const readdir = fs.readdir;
    let reverse = false;
    fs.readdir = async (...args) => {
      const entries = await readdir(...args);
      entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      return reverse ? entries.reverse() : entries;
    };
    syncBuiltinESMExports();
    const { extractDataset } = await import(${JSON.stringify(entrypoint.href)});
    const extract = () => extractDataset(process.argv[1], {}, { includeResources: false });
    const baseline = await extract();
    assert.deepEqual(baseline.functions.map((method) => [method.fullName, method.sourceFile, method.arguments[0].Name]), [
      ['AlphaButton:Sample', 'Interface/AddOns/Alpha/A/Nested.lua', 'first'],
      ['AlphaZButton:Sample', 'Interface/AddOns/Alpha/A/Nested.lua', 'first'],
    ]);
    reverse = true;
    assert.deepEqual(await extract(), baseline);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script, source], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('a wider type definition preserves all previously seen declaration sources', async (t) => {
  const source = await tempDirectory(t);
  const directory = 'Interface/AddOns/Blizzard_APIDocumentationGenerated';
  const generated = path.join(source, directory);
  await mkdir(generated, { recursive: true });

  for (const [index, name] of ['Alpha', 'Bravo', 'Charlie', 'Delta'].entries()) {
    const fields = Array.from({ length: [1, 2, 4, 3][index] }, (_, field) => `{ Name = "field${field}" }`);
    await writeFile(path.join(generated, name + '.lua'), `
      local ${name} = { Name = "${name}", Tables = {
        { Name = "SharedRecord", Fields = { ${fields.join(', ')} } },
      } }
    `);
  }

  const dataset = await extractDataset(source, {}, { includeResources: false });
  const [record] = dataset.structures;
  assert.equal(record.fields.length, 4);
  assert.equal(record.sourceFile, directory + '/Charlie.lua');
  assert.deepEqual(new Set(record.metadata.AlternateSourceFiles),
    new Set(['Alpha', 'Bravo', 'Delta'].map((name) => directory + '/' + name + '.lua')));
});
