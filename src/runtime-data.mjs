import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import * as z from 'zod/v4';
import { matchesChannel } from './channels.mjs';

const name = z.string().min(1).max(200).regex(/^[A-Za-z0-9_.:$\/-]+$/);
const names = z.array(name).max(2000).refine((values) => new Set(values).size === values.length, 'Duplicate requested name');
const localizedNames = names.refine((values) => values.every((value) => /^[A-Z][A-Z0-9_]*$/.test(value)),
  'Localized keys must be explicit uppercase names');
const flag = z.boolean();
const dimension = z.number().finite().nonnegative();
const coordinate = z.number().finite();
const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024;
export const runtimeSchema = z.object({
  schemaVersion: z.literal(1),
  source: z.object({
    kind: z.literal('wow-client-observation'), channel: z.enum(['retail', 'forever']),
    clientVersion: z.string().regex(/^\d+\.\d+\.\d+\.\d+$/),
    locale: z.enum(['deDE', 'enUS', 'esES', 'esMX', 'frFR', 'itIT', 'koKR', 'ptBR', 'ruRU', 'zhCN', 'zhTW']),
    collectorVersion: z.literal('1'),
    capturedAt: z.string().datetime(), interfaceVersion: z.number().int().positive(), projectId: z.literal([1, 18]),
  }).strict(),
  requested: z.object({ cvars: names, atlases: names, symbols: names, globalStrings: localizedNames }).strict(),
  records: z.object({
    cvars: z.array(z.object({ name, defaultValue: z.string().max(65536),
      isStoredServerAccount: flag, isStoredServerCharacter: flag, isLockedFromUser: flag, isSecure: flag, isReadOnly: flag }).strict()).max(2000),
    atlases: z.array(z.object({ name, width: dimension, height: dimension,
      leftTexCoord: coordinate, rightTexCoord: coordinate, topTexCoord: coordinate, bottomTexCoord: coordinate,
      tilesHorizontally: flag, tilesVertically: flag }).strict()).max(2000),
    symbols: z.array(z.object({ name, type: z.enum(['function', 'table', 'string', 'number', 'boolean', 'userdata', 'thread']) }).strict()).max(2000),
    globalStrings: z.array(z.object({ name, value: z.string().max(65536) }).strict()).max(2000),
  }).strict(),
  failed: z.object({ cvars: names, atlases: names, symbols: names, globalStrings: names }).strict(),
  missing: z.object({ cvars: names, atlases: names, symbols: names, globalStrings: names }).strict(),
}).strict().superRefine((data, context) => {
  if (!matchesChannel(data.source.clientVersion, data.source.channel)) {
    context.addIssue({ code: 'custom', path: ['source', 'channel'], message: 'Client version does not match the snapshot channel' });
  }
  const expectedProjectId = data.source.channel === 'forever' ? 18 : 1;
  if (data.source.projectId !== expectedProjectId) {
    context.addIssue({ code: 'custom', path: ['source', 'projectId'], message: 'Client project does not match the snapshot channel' });
  }
  for (const kind of Object.keys(data.records)) {
    const requested = new Set(data.requested[kind]);
    const found = data.records[kind].map((record) => record.name);
    const accounted = [...found, ...data.failed[kind], ...data.missing[kind]];
    if (new Set(accounted).size !== accounted.length || accounted.some((key) => !requested.has(key))
      || accounted.length !== requested.size) {
      context.addIssue({ code: 'custom', path: ['records', kind], message: 'Records must be unique requested names and separate from failed queries' });
    }
  }
});

export async function loadRuntimeData(file) {
  // Opening a POSIX FIFO for reading can wait for a writer before stat.
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  let bytes;
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error('Runtime snapshot must be a regular file');
    const { size } = stats;
    if (size > MAX_SNAPSHOT_BYTES) throw new Error('Runtime snapshot exceeds the 10 MB limit');

    // Read a bounded amount from the same file inspected above, including a byte to detect growth.
    bytes = Buffer.allocUnsafe(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error('Runtime snapshot size changed while reading; save a stable JSON file and retry');
    bytes = bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
  let decoded;
  try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('Runtime snapshot must be valid UTF-8'); }
  let data;
  try { data = JSON.parse(decoded); } catch { throw new Error('Runtime snapshot must be a data-only JSON file'); }
  const result = runtimeSchema.safeParse(data);
  if (!result.success) {
    const field = result.error.issues[0].path.join('.') || '<root>';
    throw new Error(`Runtime snapshot does not match the documented schema at ${field}; current CVar values and unrequested fields are not accepted`);
  }
  return result.data;
}

export async function loadRuntimeSnapshots(files) {
  const paths = Array.isArray(files) ? [...files] : files ? [files] : [];
  if (paths.some((file) => !file || (typeof file === 'string' && !file.trim()))) {
    throw new TypeError('Each configured file requires a non-empty runtime snapshot path');
  }
  const snapshots = await Promise.all(paths.map(async (file) => {
    try {
      return await loadRuntimeData(file);
    } catch (error) {
      throw new Error(`Could not load runtime snapshot "${file}": ${error.message}`, { cause: error });
    }
  }));
  const identities = new Set();
  for (const snapshot of snapshots) {
    const { channel, clientVersion, locale } = snapshot.source;
    const identity = JSON.stringify([channel, clientVersion, locale]);
    if (identities.has(identity)) throw new Error(`Duplicate runtime snapshot for ${channel} ${clientVersion} ${locale}`);
    identities.add(identity);
  }
  return snapshots;
}

export function runtimeLookup(snapshot, name, kind, info, locale) {
  if (Array.isArray(snapshot)) {
    const candidates = snapshot.filter(({ source }) => source.channel === (info.channel ?? 'retail')
      && source.clientVersion === info.clientVersion);
    const selected = locale ? candidates.find(({ source }) => source.locale === locale) : candidates[0];
    const ambiguous = !locale && candidates.length > 1;
    if (ambiguous || (snapshot.length && !selected)) return { available: false,
      availableLocales: candidates.map(({ source }) => source.locale).sort(),
      reason: ambiguous ? 'Multiple locales are available for this build. Specify locale to select an observation.'
        : 'No local snapshot matches the selected channel, build, and requested locale.' };
    snapshot = selected;
  }
  if (!snapshot) return { available: false, reason: 'No local runtime snapshot loaded. Collect selected names with tools/WowApiSnapshot and start with --runtime-data snapshot.json.' };
  if (snapshot.source.channel !== (info.channel ?? 'retail') || snapshot.source.clientVersion !== info.clientVersion || (locale && snapshot.source.locale !== locale)) {
    return { available: false, source: snapshot.source, reason: 'The local snapshot does not match the selected channel, build, or requested locale.' };
  }
  const category = { cvar: 'cvars', atlas: 'atlases', symbol: 'symbols', globalstring: 'globalStrings' }[kind];
  const requested = snapshot.requested[category].includes(name);
  const entry = snapshot.records[category].find((record) => record.name === name);
  return { available: true, source: snapshot.source, requested, found: Boolean(entry),
    failed: snapshot.failed[category].includes(name), missing: snapshot.missing[category].includes(name), ...(entry ? { entry } : {}),
    limitation: 'An observation from one client session, not a complete registry, API signature, or permission to redistribute captured content. Unrequested or failed queries do not establish absence.' };
}
