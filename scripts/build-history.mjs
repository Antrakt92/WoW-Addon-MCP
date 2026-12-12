import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { compareVersions } from './lib/dataset-manifest.mjs';
import { channelProfile, channelSourceRoot, matchesChannel } from '../src/channels.mjs';
import { loadCatalog } from '../src/data-store.mjs';

const repository = 'https://github.com/Gethe/wow-ui-source';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) throw new Error(result.error?.message || result.stderr?.trim() || `${command} ${args.join(' ')} failed`);
  return result.stdout?.trim() ?? '';
}

function gitOptions(root) {
  return ['--no-replace-objects', '-c', `safe.directory=${root.replaceAll('\\', '/')}`, '-C', root];
}

function git(root, ...args) {
  return run('git', [...gitOptions(root), ...args]);
}

function versionOption(value, name, fallback) {
  if (value === undefined) return fallback;
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(value)) throw new Error(`Invalid --${name} version: ${value}`);
  return value;
}

function canonicalSnapshots(sourceRoot, ref, channel) {
  const lines = git(sourceRoot, 'log', ref, '--format=%H%x09%cI%x09%s').split('\n');
  const snapshots = new Map();
  for (const line of lines) {
    const [commit, commitDate, subject] = line.split('\t');
    const match = /^(\d+\.\d+\.\d+) \((\d+)\)$/.exec(subject);
    if (!match || !matchesChannel(match[1], channel) || snapshots.has(match[1])) continue;
    snapshots.set(match[1], { version: match[1], build: match[2], commit, commitDate });
  }
  return [...snapshots.values()].sort((left, right) => compareVersions(left.version, right.version));
}

export function snapshotsInRange(candidates, from, to) {
  function compare(snapshot, bound) {
    const version = bound.split('.').length === 4 ? snapshot.version + '.' + snapshot.build : snapshot.version;
    return compareVersions(version, bound);
  }
  return candidates.filter((snapshot) => compare(snapshot, from) >= 0 && compare(snapshot, to) <= 0);
}

function fetchHistory(sourceRoot, branch) {
  const shallow = git(sourceRoot, 'rev-parse', '--is-shallow-repository') === 'true';
  run('git', [...gitOptions(sourceRoot), 'fetch', ...(shallow ? ['--unshallow'] : []),
    '--filter=blob:none', 'origin', branch], { stdio: 'inherit' });
}

function hasCommit(sourceRoot, commit) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/i.test(commit)) {
    throw new Error('Pinned history entry is missing a valid source commit');
  }
  const result = spawnSync('git', [...gitOptions(sourceRoot), 'cat-file', '-t', commit], {
    encoding: 'utf8',
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  });
  if (result.error) throw result.error;
  return result.status === 0 && result.stdout.trim() === 'commit';
}

export function selectHistorySnapshots(sourceRoot, { branch, channel, from, to, pinned }) {
  if (pinned === undefined) {
    fetchHistory(sourceRoot, branch);
    return snapshotsInRange(canonicalSnapshots(sourceRoot, 'FETCH_HEAD', channel), from, to);
  }

  const snapshots = snapshotsInRange(pinned, from, to);
  const missingCommits = () => snapshots.filter(({ commit }) => !hasCommit(sourceRoot, commit));
  if (!missingCommits().length) return snapshots;
  fetchHistory(sourceRoot, branch);
  const missing = missingCommits();
  if (missing.length) {
    throw new Error('Pinned source commits are unavailable: ' + missing.map(({ commit }) => commit).join(', '));
  }
  return snapshots;
}

export async function withHistoryWorktree(sourceRoot, prefix, commit, build) {
  const directory = await mkdtemp(prefix + '-');
  let added = false;
  let buildError;
  try {
    git(sourceRoot, 'worktree', 'add', '--detach', directory, commit);
    added = true;
    return await build(directory);
  } catch (error) {
    buildError = error;
    throw error;
  } finally {
    try {
      // An ordinary removal protects any edits made while the rebuild ran.
      if (added) git(sourceRoot, 'worktree', 'remove', directory);
      else await rmdir(directory).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    } catch (error) {
      const cleanupMessage = `Could not remove temporary history worktree ${directory}: ${error.message}`;
      if (buildError) throw new AggregateError([buildError, error], `${buildError.message}; ${cleanupMessage}`);
      throw new Error(cleanupMessage, { cause: error });
    }
  }
}

async function main() {
  const { values: options } = parseArgs({
    options: {
      channel: { type: 'string', default: 'retail' },
      from: { type: 'string' },
      to: { type: 'string' },
      pinned: { type: 'boolean' },
      resources: { type: 'boolean' },
      'allow-partial-resources': { type: 'boolean' },
    },
  });
  const { channel } = options;
  const { branch, sourceCacheDirectory } = channelProfile(channel);
  const sourceRoot = channelSourceRoot(channel);
  const worktreePrefix = path.resolve('.cache', channel === 'retail' ? 'wow-ui-history' : 'wow-ui-forever-history');
  const from = versionOption(options.from, 'from', channel === 'retail' ? '10.0.0' : '1.60.0');
  const to = versionOption(options.to, 'to', '999.999.999');
  const fromPatch = from.split('.').slice(0, 3).join('.');
  const toPatch = to.split('.').slice(0, 3).join('.');
  if ((from === fromPatch || to === toPatch ? compareVersions(fromPatch, toPatch) : compareVersions(from, to)) > 0) {
    throw new Error('--from must not be later than --to');
  }
  if (!existsSync(path.join(sourceRoot, '.git'))) {
    throw new Error(`Expected a ${channel} source checkout at ${sourceCacheDirectory}. If the path is missing, run\n`
      + `git clone --filter=blob:none --single-branch --branch ${branch} ${repository}.git ${sourceCacheDirectory}`);
  }
  const origin = git(sourceRoot, 'remote', 'get-url', 'origin').replace(/\/?$/, '').replace(/\.git$/, '');
  if (origin !== repository) throw new Error(`Unexpected source origin: ${origin}`);

  const pinned = options.pinned ? (await loadCatalog(undefined, { channel })).listVersions() : undefined;
  const snapshots = selectHistorySnapshots(sourceRoot, { branch, channel, from, to, pinned });
  if (snapshots.length === 0) throw new Error(`No versions found between ${from} and ${to}`);

  await withHistoryWorktree(sourceRoot, worktreePrefix, snapshots[0].commit, async (worktreeRoot) => {
    for (const [index, snapshot] of snapshots.entries()) {
      if (index > 0) git(worktreeRoot, 'checkout', '--detach', snapshot.commit);
      console.log(`\n[${index + 1}/${snapshots.length}] Building ${channel} ${snapshot.version} (${snapshot.build})`);
      run(process.execPath, [
        'scripts/build-dataset.mjs',
        '--channel', channel,
        '--source', worktreeRoot,
        '--source-commit', snapshot.commit,
        '--client-version', `${snapshot.version}.${snapshot.build}`,
        ...(options.resources ? [] : ['--api-only']),
        ...(options['allow-partial-resources'] ? ['--allow-partial-resources'] : []),
      ], { stdio: 'inherit' });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
