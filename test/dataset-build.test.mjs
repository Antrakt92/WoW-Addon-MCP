import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { selectHistorySnapshots, snapshotsInRange, withHistoryWorktree } from '../scripts/build-history.mjs';
import { prepareCatalogArchive, writeArchiveBytes } from '../scripts/lib/dataset-archive.mjs';

const builder = fileURLToPath(new URL('../scripts/build-dataset.mjs', import.meta.url));
const updater = fileURLToPath(new URL('../scripts/update-data.mjs', import.meta.url));
const history = fileURLToPath(new URL('../scripts/build-history.mjs', import.meta.url));
const summary = fileURLToPath(new URL('../scripts/dataset-summary.mjs', import.meta.url));

test('history accepts patch and exact-build bounds without excluding the selected build', () => {
  const prior = { version: '12.1.0', build: '70100' };
  const current = { version: '12.1.5', build: '70961' };
  const later = { version: '12.1.7', build: '71240' };
  const snapshots = [prior, current, later];
  assert.deepEqual(snapshotsInRange(snapshots, '12.1.5', '12.1.5'), [current]);
  assert.deepEqual(snapshotsInRange(snapshots, '12.1.5.70961', '12.1.5.70961'), [current]);
  assert.deepEqual(snapshotsInRange(snapshots, '12.1.5.70961', '12.1.5'), [current]);
  assert.deepEqual(snapshotsInRange(snapshots, '12.1.5.70962', '12.1.7'), [later]);
  assert.deepEqual(snapshotsInRange(snapshots, '12.1.0', '12.1.5.70960'), [prior]);
});

test('manifest rename failure keeps the old catalog readable and allows a retry', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-manifest-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = path.join(root, 'manifest.json');
  const helper = new URL('../scripts/lib/dataset-manifest.mjs', import.meta.url).href;
  const before = JSON.stringify({ schemaVersion: 1, channel: 'retail', default: '12.1.5',
    versions: [{ version: '12.1.5', clientVersion: '12.1.5.70961' }] });
  await writeFile(manifest, before);
  const script = [
    "import assert from 'node:assert/strict';",
    "import fs from 'node:fs/promises';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "const manifest = process.argv[1];",
    "const rename = fs.rename;",
    "let fail = true;",
    "fs.rename = async (...args) => { if (fail) throw new Error('injected rename failure'); return rename(...args); };",
    "syncBuiltinESMExports();",
    "const { updateManifest } = await import(process.argv[2]);",
    "const entry = { version: '12.1.5', clientVersion: '12.1.5.70963' };",
    "const before = await fs.readFile(manifest, 'utf8');",
    "await fs.writeFile(manifest + '.tmp', 'other owner');",
    "await assert.rejects(updateManifest(manifest, entry), { code: 'EEXIST' });",
    "assert.equal(await fs.readFile(manifest + '.tmp', 'utf8'), 'other owner');",
    "await fs.unlink(manifest + '.tmp');",
    "await assert.rejects(updateManifest(manifest, entry), /injected rename failure/);",
    "assert.equal(await fs.readFile(manifest, 'utf8'), before);",
    "await assert.rejects(fs.access(manifest + '.tmp'), { code: 'ENOENT' });",
    "fail = false;",
    "assert.equal((await updateManifest(manifest, entry)).versions[0].clientVersion, entry.clientVersion);",
  ].join('\n');
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script, manifest, helper], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('manifest update reports a write failure even if closing the staging file also fails', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-manifest-write-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = path.join(root, 'manifest.json');
  const helper = new URL('../scripts/lib/dataset-manifest.mjs', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';

    const manifest = process.argv[1];
    const originalOpen = fs.open;
    let fail = false;
    fs.open = async (...args) => {
      const handle = await originalOpen(...args);
      if (!fail) return handle;
      return {
        async writeFile() { throw new Error('injected manifest write failure'); },
        async close() {
          await handle.close();
          throw new Error('injected manifest close failure');
        },
      };
    };
    syncBuiltinESMExports();

    const { updateManifest } = await import(process.argv[2]);
    const previous = { version: '12.1.5', clientVersion: '12.1.5.70961' };
    const next = { ...previous, clientVersion: '12.1.5.70963' };
    await updateManifest(manifest, previous);
    const before = await fs.readFile(manifest, 'utf8');
    fail = true;
    await assert.rejects(updateManifest(manifest, next), (error) => {
      assert.match(error.message, /injected manifest write failure/);
      assert.match(error.message, /injected manifest close failure/);
      return true;
    });
    assert.equal(await fs.readFile(manifest, 'utf8'), before);
    await assert.rejects(fs.access(manifest + '.tmp'), { code: 'ENOENT' });
    fail = false;
    assert.deepEqual((await updateManifest(manifest, next)).versions, [next]);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script, manifest, helper], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('preparing a replacement keeps the current archive readable and supports retries', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-dataset-replacement-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = path.join(root, '12.1.5.json.gz');
  const prepare = (dataset, overrides = {}) => prepareCatalogArchive({
    output, previous: output, dataset, validatePath: async () => {}, ...overrides,
  });
  const { compressed: oldBytes } = await prepare({ build: 70961 });
  await writeArchiveBytes(output, oldBytes);
  assert.equal((await prepare({ build: 70961 })).write, false);
  await assert.rejects(prepare({ build: 70962 }, { explicit: true }), /already contains different data/);
  const next = await prepare({ build: 70962 });
  assert.notEqual(next.path, output);
  assert.equal(next.write, true);
  await assert.rejects(writeArchiveBytes(output, next.compressed), /Archive content conflicts/);
  await assert.rejects(readFile(`${output}.tmp`), { code: 'ENOENT' });
  await writeArchiveBytes(next.path, next.compressed);
  assert.deepEqual(await readFile(output), oldBytes);
  const retried = await prepare({ build: 70962 });
  assert.equal(retried.path, next.path);
  assert.equal(retried.write, false);
  assert.equal((await prepare({ build: 70962 }, { previous: next.path })).path, next.path);
});

test('archive publication reports both the write failure and failed staging cleanup', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-archive-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = path.join(root, 'snapshot.json.gz');
  const helper = new URL('../scripts/lib/dataset-archive.mjs', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';

    const output = process.argv[1];
    const link = fs.link;
    const unlink = fs.unlink;
    let fail = true;
    fs.link = async (...args) => {
      if (fail) throw new Error('injected archive publication failure');
      return link(...args);
    };
    fs.unlink = async (...args) => {
      if (fail) throw new Error('injected archive cleanup failure');
      return unlink(...args);
    };
    syncBuiltinESMExports();

    const { writeArchiveBytes } = await import(process.argv[2]);
    const bytes = Buffer.from('archive fixture');
    await assert.rejects(writeArchiveBytes(output, bytes), (error) => {
      assert.match(error.message, /injected archive publication failure/);
      assert.match(error.message, /injected archive cleanup failure/);
      return true;
    });
    await assert.rejects(fs.access(output), { code: 'ENOENT' });
    assert.deepEqual(await fs.readFile(output + '.tmp'), bytes);
    fail = false;
    await fs.unlink(output + '.tmp');
    await writeArchiveBytes(output, bytes);
    assert.deepEqual(await fs.readFile(output), bytes);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script, output, helper], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

async function fixture(t, { version = '12.1.5.70961', subject = '12.1.5 (70961)' } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wow-dataset-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'source');
  await mkdir(directory);
  const git = (...args) => execFileSync('git', ['-C', directory, ...args], { stdio: 'pipe' });
  git('init', '--quiet');
  if (version) {
    await writeFile(path.join(directory, 'version.txt'), `${version}\n`);
    git('add', '--', 'version.txt');
  }
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', subject);
  const manifest = path.join(root, 'manifest.json');
  const run = (...args) => spawnSync(process.execPath,
    [builder, '--source', directory, '--manifest', manifest, ...args], { encoding: 'utf8' });
  return { directory, manifest, run };
}

async function commitFixtureDocumentation(directory) {
  const git = (...args) => execFileSync('git', ['-C', directory, ...args], { stdio: 'pipe' });
  const documentation = path.join(directory, 'Interface', 'AddOns', 'Blizzard_APIDocumentationGenerated');
  await mkdir(documentation, { recursive: true });
  await Promise.all(Array.from({ length: 300 }, (_, index) => {
    const name = `FixtureSystem${index}`;
    const functions = Array.from({ length: 5 }, (_, fn) => `{ Name = "Function${fn}" }`).join(',');
    return writeFile(path.join(documentation, `${name}.lua`),
      `local System = { Name = "${name}", Namespace = "${name}", Functions = { ${functions} } }\n`);
  }));
  git('add', '--', 'Interface');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Add API documentation fixture');
  return git;
}

test('a local branch name does not change exact-build archive bytes', async (t) => {
  const { directory, manifest, run } = await fixture(t, { version: '10.2.7.56823' });
  const git = await commitFixtureDocumentation(directory);
  git('switch', '--quiet', '-c', 'local-maintenance');
  const named = run('--api-only');
  assert.equal(named.status, 0, named.stderr);
  const before = JSON.parse(named.stdout);
  const originalArchive = await readFile(before.output);
  const originalManifest = await readFile(manifest);

  git('switch', '--quiet', '--detach');
  const detached = run('--api-only');
  assert.equal(detached.status, 0, detached.stderr);
  const after = JSON.parse(detached.stdout);
  assert.equal(before.source.commit, after.source.commit);
  assert.equal(before.source.branch, 'live');
  assert.equal(after.output, before.output);
  assert.deepEqual(await readFile(after.output), originalArchive);
  assert.deepEqual(await readFile(manifest), originalManifest);
});

test('API-only rebuild refuses to retain a missing or invalid resource archive and permits full recovery', async (t) => {
  const { directory, manifest, run } = await fixture(t, { version: '10.2.7.56823' });
  await commitFixtureDocumentation(directory);
  const full = run();
  assert.equal(full.status, 0, full.stderr);
  const first = JSON.parse(full.stdout);
  const resource = path.resolve(path.dirname(manifest), first.resourceFile);
  const resourceBytes = await readFile(resource);
  const manifestBytes = await readFile(manifest);
  const apiOnly = run('--api-only');
  assert.equal(apiOnly.status, 0, apiOnly.stderr);
  assert.equal(JSON.parse(apiOnly.stdout).resourceFile, first.resourceFile);

  await unlink(resource);
  const missing = run('--api-only');
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /Cannot retain .*resource archive.*Rebuild without --api-only/);
  assert.deepEqual(await readFile(manifest), manifestBytes);
  await writeFile(resource, 'not a gzip archive');
  const corrupted = run('--api-only');
  assert.equal(corrupted.status, 1, corrupted.stderr);
  assert.match(corrupted.stderr, /Cannot retain .*resource archive.*Rebuild without --api-only/);
  assert.deepEqual(await readFile(manifest), manifestBytes);
  const recovered = run();
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.deepEqual(await readFile(path.resolve(path.dirname(manifest), JSON.parse(recovered.stdout).resourceFile)), resourceBytes);
});

test('pinned history reads matching cached commits without fetching its unavailable origin', async (t) => {
  const { directory } = await fixture(t);
  const git = (...args) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim();
  const current = { version: '12.1.5', build: '70961', commit: git('rev-parse', 'HEAD') };
  const skipped = { version: '12.1.7', build: '71240', commit: 'a'.repeat(40) };
  git('remote', 'add', 'origin', pathToFileURL(path.join(directory, 'missing-origin')).href);
  const common = { branch: 'live', channel: 'retail', pinned: [current, skipped] };
  assert.deepEqual(selectHistorySnapshots(directory, {
    ...common, from: '12.1.5', to: '12.1.5',
  }), [current]);
  assert.deepEqual(selectHistorySnapshots(directory, {
    ...common, from: '99.0.0', to: '99.0.0',
  }), []);
  assert.equal(git('rev-parse', 'HEAD'), current.commit);
});

test('pinned history fetches missing selected commits without advancing the source checkout', async (t) => {
  const { directory } = await fixture(t);
  const clone = path.join(path.dirname(directory), 'shallow');
  const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  const earlier = { version: '12.1.5', build: '70961', commit: git(directory, 'rev-parse', 'HEAD') };
  git(directory, 'branch', '-M', 'live');
  git(directory, 'config', 'uploadpack.allowFilter', 'true');
  git(directory, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', '12.1.7 (71240)');
  execFileSync('git', ['clone', '--quiet', '--depth', '1', pathToFileURL(directory).href, clone], { stdio: 'pipe' });
  assert.equal(git(clone, 'rev-parse', '--is-shallow-repository'), 'true');
  assert.throws(() => git(clone, 'cat-file', '-e', earlier.commit), { status: 1 });
  const head = git(clone, 'rev-parse', 'HEAD');
  assert.deepEqual(selectHistorySnapshots(clone, {
    branch: 'live', channel: 'retail', from: '12.1.5', to: '12.1.5', pinned: [earlier],
  }), [earlier]);
  assert.equal(git(clone, 'cat-file', '-t', earlier.commit), 'commit');
  assert.equal(git(clone, 'rev-parse', 'HEAD'), head);
});

test('a failed history build retains its error when Git protects an edited worktree', async (t) => {
  const { directory } = await fixture(t);
  const git = (...args) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim();
  const upstream = git('rev-parse', 'HEAD');
  const buildError = new Error('injected history build failure');
  let scratch;
  let retainedFile;
  try {
    await assert.rejects(withHistoryWorktree(directory, path.join(path.dirname(directory), 'history'), upstream, async (worktree) => {
      scratch = worktree;
      retainedFile = path.join(scratch, 'retained-edit.txt');
      await writeFile(retainedFile, 'preserve this edit');
      throw buildError;
    }), (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors[0], buildError);
      assert.match(error.message, /injected history build failure; Could not remove temporary history worktree/);
      assert.ok(error.message.includes(scratch));
      return true;
    });
    assert.equal(await readFile(retainedFile, 'utf8'), 'preserve this edit');
  } finally {
    if (retainedFile) await unlink(retainedFile);
    if (scratch) git('worktree', 'remove', scratch);
  }
  assert.equal(git('rev-parse', 'HEAD'), upstream);
});

test('build reports the original error when lock cleanup also fails', async (t) => {
  const { directory, manifest } = await fixture(t);
  const lock = manifest + '.lock';
  const hook = [
    "import fs from 'node:fs/promises';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const unlink = fs.unlink;',
    "fs.unlink = async (target) => { if (target === process.env.TEST_BUILD_LOCK) throw new Error('injected lock cleanup failure'); return unlink(target); };",
    'syncBuiltinESMExports();',
  ].join('\n');
  const result = spawnSync(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(hook), builder,
    '--source', directory, '--manifest', manifest, '--client-version', '12.1.5.70962',
  ], { encoding: 'utf8', env: { ...process.env, TEST_BUILD_LOCK: lock } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Requested client version 12\.1\.5\.70962 does not match the source revision/);
  assert.match(result.stderr, /could not release dataset build lock.*injected lock cleanup failure/i);
  await assert.rejects(readFile(manifest), { code: 'ENOENT' });
  assert.equal(typeof JSON.parse(await readFile(lock, 'utf8')).pid, 'number');
});

test('build refuses to label a source revision as a different client build', async (t) => {
  const current = await fixture(t);
  const historical = await fixture(t, { version: null, subject: '10.0.0 (46549)' });
  for (const [repo, claimed, documented] of [
    [current, '12.1.5.70962', '12.1.5.70961'],
    [historical, '10.0.0.46550', '10.0.0.46549'],
  ]) {
    const result = repo.run('--client-version', claimed);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /does not match the source revision/);
    assert.ok(result.stderr.includes(documented));
    await assert.rejects(readFile(repo.manifest), { code: 'ENOENT' });
  }
});

test('build refuses a checkout that moved after the upstream commit was selected', async (t) => {
  const current = await fixture(t);
  const result = current.run('--source-commit', '0'.repeat(40));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not match the requested source commit/);
  await assert.rejects(readFile(current.manifest), { code: 'ENOENT' });
});

test('build refuses dirty source and preflights incompatible manifests and output collisions', async (t) => {
  const dirty = await fixture(t);
  await writeFile(path.join(dirty.directory, 'version.txt'), '12.1.5.70962\n');
  const dirtyBuild = dirty.run();
  assert.equal(dirtyBuild.status, 1);
  assert.match(dirtyBuild.stderr, /uncommitted Interface or version.txt changes/);

  const clean = await fixture(t);
  const colliding = clean.run('--output', clean.manifest);
  assert.equal(colliding.status, 1);
  assert.match(colliding.stderr, /must use distinct paths/);
  await assert.rejects(readFile(clean.manifest), { code: 'ENOENT' });

  const unknownManifest = '{"schemaVersion":2,"channel":"retail","versions":[]}';
  await writeFile(clean.manifest, unknownManifest);
  const unsupported = clean.run();
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stderr, /Unsupported manifest schema: 2/);
  assert.equal(await readFile(clean.manifest, 'utf8'), unknownManifest);

  const retained = JSON.stringify({ schemaVersion: 1, channel: 'retail', versions: [
    { version: '12.1.0', file: 'old-api.json.gz', resourceFile: 'old-resources.json.gz' },
  ] });
  await writeFile(clean.manifest, retained);
  for (const output of ['old-api.json.gz', 'old-resources.json.gz']) {
    const conflict = clean.run('--output', path.join(path.dirname(clean.manifest), output));
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /must use distinct paths/);
  }
  assert.equal(await readFile(clean.manifest, 'utf8'), retained);
});

test('build preflights output paths without modifying source or unrelated files', async (t) => {
  const { directory, manifest, run } = await fixture(t);
  const root = path.dirname(manifest);
  const sourceVersion = path.join(directory, 'version.txt');
  const alias = path.join(root, 'source-alias');
  await symlink(directory, alias, 'junction');
  for (const output of [sourceVersion, path.join(alias, 'new', 'archive.json.gz')]) {
    const overlap = run('--output', output);
    assert.equal(overlap.status, 1);
    assert.match(overlap.stderr, /overlaps its source checkout/);
  }
  assert.equal(await readFile(sourceVersion, 'utf8'), '12.1.5.70961\n');
  assert.deepEqual((await readdir(directory)).sort(), ['.git', 'version.txt']);

  const archive = path.join(root, 'archive.json.gz');
  await mkdir(archive);
  const invalid = run('--output', archive);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /not a regular file/);

  const stale = path.join(root, 'unrelated.json.gz.tmp');
  await writeFile(stale, 'preserved bytes');
  const reserved = run('--output', stale.slice(0, -4));
  assert.equal(reserved.status, 1);
  assert.match(reserved.stderr, /temporary file already exists/);
  assert.equal(await readFile(stale, 'utf8'), 'preserved bytes');
  await assert.rejects(readFile(manifest), { code: 'ENOENT' });
});

test('build locks the manifest before source validation and releases the lock on failure', async (t) => {
  const repo = await fixture(t);
  const lock = `${repo.manifest}.lock`;
  const owner = '{"pid":12345}';
  await writeFile(lock, owner);

  const blocked = repo.run('--client-version', '12.1.5.70962');
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /Another dataset build holds the lock/);
  assert.ok(blocked.stderr.includes(lock));
  assert.equal(await readFile(lock, 'utf8'), owner);
  await assert.rejects(readFile(repo.manifest), { code: 'ENOENT' });

  await unlink(lock);
  const invalid = repo.run('--client-version', '12.1.5.70962');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /does not match the source revision/);
  await assert.rejects(readFile(lock), { code: 'ENOENT' });

  const collision = repo.run('--output', lock);
  assert.equal(collision.status, 1);
  assert.match(collision.stderr, /must use distinct paths/);
  await assert.rejects(readFile(lock), { code: 'ENOENT' });
});

test('build rejects unknown options before touching the catalog', async (t) => {
  const repo = await fixture(t);
  const result = repo.run('--api-ony');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown option '--api-ony'/);
  await assert.rejects(readFile(repo.manifest), { code: 'ENOENT' });
  await assert.rejects(readFile(`${repo.manifest}.lock`), { code: 'ENOENT' });
});

test('refresh and history reject unknown options and missing values before Git or writes', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wow-dataset-arguments-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // Prevent any Git lookup from reaching the real repository or the network
  // if a guard regresses.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path')), PATH: directory };
  for (const [script, args, message] of [
    [updater, ['--unknown'], /Unknown option '--unknown'/],
    [updater, ['--channel'], /argument missing/],
    [history, ['--unknown'], /Unknown option '--unknown'/],
    [history, ['--from'], /argument missing/],
    [history, ['--to'], /argument missing/],
    [history, ['--from=invalid'], /Invalid --from version/],
    [history, ['--from', '12.1.5', '--to', '12.0.0'], /--from must not be later than --to/],
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], { cwd: directory, env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
  await assert.rejects(readFile(path.join(directory, '.cache')), { code: 'ENOENT' });
});

test('dataset summary reads one manifest and rejects ignored arguments', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wow-dataset-summary-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const manifest = { schemaVersion: 1, channel: 'forever', default: '1.60.1', versions: [] };
  await writeFile(path.join(directory, 'forever.json'), JSON.stringify(manifest));
  const run = (...args) => spawnSync(process.execPath, [summary, ...args], { cwd: directory, encoding: 'utf8' });

  const formatted = run('forever.json');
  assert.equal(formatted.status, 0, formatted.stderr);
  assert.equal(formatted.stdout.trim(), JSON.stringify(manifest, null, 2));
  const compact = run('--json', 'forever.json');
  assert.equal(compact.status, 0, compact.stderr);
  assert.equal(compact.stdout.trim(), JSON.stringify(manifest));
  for (const [args, diagnostic] of [
    [['--jsno', 'forever.json'], /Unknown option '--jsno'/],
    [['forever.json', 'retail.json'], /one manifest path/],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, diagnostic);
    assert.equal(result.stdout, '');
  }
});

test('history builds isolate temporary checkouts and preserve preexisting worktrees', async (t) => {
  const { directory } = await fixture(t);
  const prefix = path.join(directory, 'history');
  await mkdir(prefix);
  await writeFile(path.join(prefix, 'saved-edit.txt'), 'keep the unrelated work');
  const sandboxes = await Promise.all([1, 2].map(() => withHistoryWorktree(directory, prefix, 'HEAD', async (checkout) => {
    assert.equal((await readFile(path.join(checkout, 'version.txt'), 'utf8')).trim(), '12.1.5.70961');
    return checkout;
  })));
  assert.notEqual(sandboxes[0], sandboxes[1]);
  assert.equal(await readFile(path.join(prefix, 'saved-edit.txt'), 'utf8'), 'keep the unrelated work');
  await assert.rejects(withHistoryWorktree(directory, prefix, 'unavailable-ref', () => assert.fail('callback ran')));
  assert.deepEqual((await readdir(directory)).sort(), ['.git', 'history', 'version.txt']);
});
