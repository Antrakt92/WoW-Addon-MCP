import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { channelProfile } from '../src/channels.mjs';

const repository = 'https://github.com/Gethe/wow-ui-source.git';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) {
    throw new Error(result.error?.message || result.stderr?.trim() || `${command} ${args.join(' ')} failed`);
  }
  return result.stdout?.trim() ?? '';
}

const normalizedOrigin = (origin) => origin.replace(/\/$/, '').replace(/\.git$/, '');

export function refreshSourceCheckout(sourceRoot, branch, expectedOrigin = repository) {
  const safeRoot = sourceRoot.replaceAll('\\', '/');
  const gitArgs = ['-c', `safe.directory=${safeRoot}`, '-C', sourceRoot];
  const readGit = (...args) => run('git', [...gitArgs, ...args]);
  const runGit = (...args) => run('git', [...gitArgs, ...args], { stdio: 'inherit' });
  if (!existsSync(path.join(sourceRoot, '.git'))) {
    run('git', ['clone', '--depth', '1', '--branch', branch, expectedOrigin, sourceRoot], { stdio: 'inherit' });
    return readGit('rev-parse', '--verify', 'HEAD');
  }

  const origin = normalizedOrigin(readGit('remote', 'get-url', 'origin'));
  if (origin !== normalizedOrigin(expectedOrigin)) {
    throw new Error(`Refusing to update unexpected origin at ${sourceRoot}: ${origin}`);
  }
  if (readGit('status', '--porcelain')) {
    throw new Error(`Refusing to update a source checkout with local changes: ${sourceRoot}`);
  }
  runGit('fetch', 'origin', branch);
  const fetchedCommit = readGit('rev-parse', '--verify', 'FETCH_HEAD^{commit}');
  runGit('checkout', branch);
  runGit('merge', '--ff-only', fetchedCommit);
  // An ahead local branch can make merge --ff-only succeed without using the fetched commit.
  if (readGit('rev-parse', '--verify', 'HEAD') !== fetchedCommit) {
    throw new Error(`Source checkout ${sourceRoot} does not match the fetched ${branch} commit ${fetchedCommit}`);
  }
  return fetchedCommit;
}

function main() {
  const { values: options } = parseArgs({
    options: {
      channel: { type: 'string', default: 'retail' },
      'allow-partial-resources': { type: 'boolean' },
    },
  });
  const { channel } = options;
  const { branch } = channelProfile(channel);
  const sourceRoot = path.resolve('.cache', channel === 'retail' ? 'wow-ui-source' : 'wow-ui-forever');
  const sourceCommit = refreshSourceCheckout(sourceRoot, branch);
  run(process.execPath, ['scripts/build-dataset.mjs', '--source', sourceRoot, '--source-commit', sourceCommit, '--channel', channel,
    ...(options['allow-partial-resources'] ? ['--allow-partial-resources'] : [])], { stdio: 'inherit' });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
