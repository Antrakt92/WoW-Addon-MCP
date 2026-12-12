import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const history = fileURLToPath(new URL('../scripts/build-history.mjs', import.meta.url));

for (const [channel, branch, cache] of [
  ['retail', 'live', '.cache/wow-ui-source'],
  ['forever', 'forever', '.cache/wow-ui-forever'],
]) {
  test(`missing ${channel} history source recommends the matching checkout without a catalog update`, async (t) => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'wow-history-guidance-'));
    t.after(() => rmdir(cwd));
    const result = spawnSync(process.execPath, [history, '--channel', channel, '--pinned'], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(await readdir(cwd), []);
    assert.match(result.stderr, /git clone /);
    assert.ok(result.stderr.includes(`--branch ${branch} `), result.stderr);
    assert.ok(result.stderr.includes(`https://github.com/Gethe/wow-ui-source.git ${cache}`), result.stderr);
    assert.doesNotMatch(result.stderr, /data:update/);
  });
}
