import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { channelProfile, matchesChannel } from '../src/channels.mjs';
import { loadCatalog } from '../src/data-store.mjs';
import { localClientBuilds } from '../src/local-client-builds.mjs';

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
  const gitArgs = ['--no-replace-objects', '-c', `safe.directory=${safeRoot}`, '-C', sourceRoot];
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

async function main() {
  const { values: options } = parseArgs({
    options: {
      channel: { type: 'string', default: 'retail' },
      'client-version': { type: 'string' },
      'match-installed': { type: 'boolean' },
      'allow-partial-resources': { type: 'boolean' },
    },
  });
  const { channel } = options;
  const { branch } = channelProfile(channel);
  let version = options['client-version'];
  if (version !== undefined && (!/^\d+\.\d+\.\d+\.\d+$/.test(version) || !matchesChannel(version, channel))) {
    throw new Error(`--client-version requires a full ${channel} client version including its build`);
  }
  if (options['match-installed']) {
    if (version !== undefined) throw new Error('Choose --match-installed or --client-version');
    const root = process.env.WOW_INSTALL_ROOT;
    if (!root?.trim()) throw new Error('--match-installed requires WOW_INSTALL_ROOT');
    const catalog = await loadCatalog(undefined, { channel });
    const [installed] = await localClientBuilds(root, new Map([[channel, catalog]]));
    if (!installed.installedVersion) {
      throw new Error(`Could not identify the installed ${channel} build (${installed.status})`);
    }
    version = installed.installedVersion;
  }
  const sourceRoot = path.resolve('.cache', channel === 'retail' ? 'wow-ui-source' : 'wow-ui-forever');
  const sourceCommit = refreshSourceCheckout(sourceRoot, branch);
  run(process.execPath, ['scripts/build-dataset.mjs', '--source', sourceRoot, '--source-commit', sourceCommit, '--channel', channel,
    ...(version === undefined ? [] : ['--client-version', version]),
    ...(options['allow-partial-resources'] ? ['--allow-partial-resources'] : [])], { stdio: 'inherit' });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
