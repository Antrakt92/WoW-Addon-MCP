import { gunzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { CHANNELS, channelManifest, channelProfile, matchesChannel } from './channels.mjs';

const SECURITY_KEY = /(secret|restrict(?:ion|ed)|taint|unsecure|secure|combat|unittoken|unitaura|forbidden|protected)/i;
const SECRET_GUARANTEES = new Set(['NeverSecret', 'NeverSecretContents', 'ReturnsNeverSecret']);
const API_STATS = ['systems', 'functions', 'methods', 'events', 'enumerations', 'structures', 'widgets'];
const RESOURCE_COUNTS = ['symbol', 'template', 'mixin', 'frame', 'cvar', 'atlas'];

function normalized(value) {
  return value.toLocaleLowerCase('en-US');
}

export function entryIdentity(entryKind, entry) {
  if (entryKind === 'function') return entry.fullName;
  if (entryKind === 'event') return entry.namespace ? `${entry.namespace}.${entry.literalName}` : entry.literalName;
  if (entryKind === 'system') return `${entry.kind}:${entry.namespace ?? ''}:${entry.name}`;
  return entry.name;
}

function exactNames(entryKind, entry) {
  const names = [entryIdentity(entryKind, entry)];
  if (entryKind === 'event') names.push(entry.literalName);
  if (entryKind === 'system') names.push(entry.name, entry.namespace);
  if (entryKind === 'enumeration') names.push(`Enum.${entry.name}`);
  return names.filter(Boolean);
}

function score(entry, query, entryKind) {
  const exact = exactNames(entryKind, entry).map(normalized);
  if (exact.includes(query)) return 0;
  const shortName = entry.name ? normalized(entry.name) : '';
  if (shortName === query) return 1;
  const names = [...exact, shortName];
  if (names.some((name) => name.startsWith(query))) return 2;
  if (names.some((name) => name.includes(query))) return 3;
  if (entry.namespace && normalized(entry.namespace).includes(query)) return 4;
  const documentation = (entry.documentation ?? []).join(' ').toLocaleLowerCase('en-US');
  return documentation.includes(query) ? 5 : Number.POSITIVE_INFINITY;
}

function hasSecurityMetadata(value) {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, nested]) => {
    if (key === 'SecureHooksAllowed') return nested === false;
    if (key === 'Environment') return nested === 'SecureOnly';
    const activeFlag = SECURITY_KEY.test(key) && !SECRET_GUARANTEES.has(key) && nested !== false && nested != null;
    return activeFlag || hasSecurityMetadata(nested);
  });
}

function resourceMatches(resources, query, { kind, exact = false, limit = 20, offset = 0 } = {}) {
  if (!resources) return { available: false, total: 0, entries: [] };
  const needle = normalized(query.trim());
  const exactMatches = [];
  const prefixMatches = [];
  const partialMatches = [];
  for (const entry of resources.entries) {
    if (kind && entry.kind !== kind) continue;
    const name = normalized(entry.name);
    if (name === needle) exactMatches.push(entry);
    else if (!exact && name.startsWith(needle)) prefixMatches.push(entry);
    else if (!exact && name.includes(needle)) partialMatches.push(entry);
  }
  const compareSources = (a, b) => Number(a.sourceKind === 'framexml-reference') - Number(b.sourceKind === 'framexml-reference')
    || a.name.localeCompare(b.name) || a.sourceFile.localeCompare(b.sourceFile) || a.sourceLine - b.sourceLine;
  const groups = [exactMatches, prefixMatches, partialMatches];
  const total = groups.reduce((count, group) => count + group.length, 0);
  let entries = [];
  let start = 0;
  for (const group of groups) {
    const end = start + group.length;
    if (end > offset && start < offset + limit) {
      entries = entries.concat(group.sort(compareSources).slice(Math.max(0, offset - start), offset + limit - start));
    }
    start = end;
  }
  return { available: true, scope: resources.scope, coverage: resources.coverage,
    total, offset, nextOffset: offset + limit < total ? offset + limit : null, entries };
}

export class WowApiStore {
  constructor(dataset) {
    this.dataset = dataset;
    this.categories = {
      function: dataset.functions,
      event: dataset.events,
      enumeration: dataset.enumerations,
      structure: dataset.structures,
      widget: dataset.widgets,
      system: dataset.systems,
    };
  }

  info() {
    return { schemaVersion: this.dataset.schemaVersion, source: this.dataset.source, stats: this.dataset.stats };
  }

  search(query, { kind, limit = 20 } = {}) {
    const needle = normalized(query.trim());
    if (!needle) return [];
    const categories = kind ? [[kind, this.categories[kind] ?? []]] : Object.entries(this.categories);
    let matches = categories
      .flatMap(([entryKind, entries]) => entries.map((entry) => ({
        entryKind, entry, rank: score(entry, needle, entryKind),
      })))
      .filter((result) => Number.isFinite(result.rank));
    if (!matches.some((match) => match.rank === 0)) {
      const alias = this.#widgetAliasMatch(needle, kind);
      if (alias) {
        matches = matches.filter(({ entryKind, entry }) => entryKind !== alias.entryKind || entry !== alias.entry);
        matches.push({ ...alias, rank: 0 });
      }
    }
    return matches
      .sort((a, b) => a.rank - b.rank || (a.entry.fullName ?? a.entry.literalName ?? a.entry.name).localeCompare(b.entry.fullName ?? b.entry.literalName ?? b.entry.name))
      .slice(0, Math.min(Math.max(limit, 1), 50));
  }

  #widgetMethod(name) {
    const separator = name.search(/[.:]/);
    if (separator === -1) return undefined;
    const widget = this.widget(name.slice(0, separator));
    const methodName = name.slice(separator + 1).trim();
    const method = widget?.methods.find((entry) => normalized(entry.name) === methodName);
    return method && (this.dataset.functions.find((entry) => entry.fullName === method.fullName) ?? method);
  }

  #widgetAliasMatch(needle, kind) {
    if (!kind || kind === 'function') {
      const method = this.#widgetMethod(needle);
      if (method) return { entryKind: 'function', entry: method };
    }
    if (!kind || kind === 'widget') {
      const aliases = this.dataset.widgets.filter((widget) => {
        const blizzardName = widget.metadata?.BlizzardSystemName;
        if (typeof blizzardName !== 'string') return false;
        const alias = normalized(blizzardName);
        return alias === needle || alias.replace(/api$/, '') === needle;
      });
      if (aliases.length === 1) return { entryKind: 'widget', entry: aliases[0] };
    }
  }

  lookup(name, kind, { allowShortNames = true } = {}) {
    const needle = normalized(name.trim());
    const categories = kind ? [[kind, this.categories[kind] ?? []]] : Object.entries(this.categories);
    const exact = [];
    const short = [];
    for (const [entryKind, entries] of categories) {
      for (const entry of entries) {
        if (exactNames(entryKind, entry).some((value) => normalized(value) === needle)) {
          exact.push({ entryKind, entry });
        } else if (allowShortNames && normalized(entry.name) === needle) {
          short.push({ entryKind, entry, matchType: 'short-name' });
        }
      }
    }
    if (exact.length) return exact;
    if (short.length === 0) {
      const alias = this.#widgetAliasMatch(needle, kind);
      if (alias) return [alias];
    }
    return short;
  }

  resources(query, { kind, exact = false, limit = 20, offset = 0 } = {}) {
    return resourceMatches(this.dataset.resources, query, { kind, exact, limit, offset });
  }

  namespace(namespace) {
    const needle = normalized(namespace.trim());
    return {
      systems: this.dataset.systems.filter((entry) => normalized(entry.namespace ?? entry.name) === needle),
      functions: this.dataset.functions.filter((entry) => normalized(entry.namespace ?? '') === needle),
      events: this.dataset.events.filter((entry) => normalized(entry.namespace ?? '') === needle),
      types: [...this.dataset.enumerations, ...this.dataset.structures].filter((entry) => normalized(entry.namespace ?? '') === needle),
    };
  }

  widget(name, includeInherited = true) {
    const direct = this.lookup(name, 'widget')[0]?.entry;
    if (!direct || !includeInherited) return direct;

    const methods = new Map(direct.methods.map((method) => [method.name, method]));
    const visited = new Set([direct.name]);
    const uncatalogedParents = [];
    const addParents = (widget) => {
      for (const parentName of widget.inherits ?? []) {
        if (visited.has(parentName)) continue;
        visited.add(parentName);
        const parent = this.lookup(parentName, 'widget')[0]?.entry;
        if (!parent) {
          uncatalogedParents.push(parentName);
          continue;
        }
        for (const method of parent.methods) {
          if (!methods.has(method.name)) methods.set(method.name, method);
        }
        addParents(parent);
      }
    };
    addParents(direct);
    return {
      ...direct,
      methods: [...methods.values()].sort((a, b) => a.name.localeCompare(b.name)),
      ...(uncatalogedParents.length ? { uncatalogedParents } : {}),
    };
  }

  restrictions(query = '', limit = 50) {
    const exact = query.trim() && this.lookup(query, 'function', { allowShortNames: false })[0]?.entry.fullName;
    const needle = normalized(exact || query.trim());
    const matches = this.dataset.functions
      .filter((entry) => hasSecurityMetadata(entry.metadata) || entry.arguments.some(hasSecurityMetadata) || entry.returns.some(hasSecurityMetadata))
      .filter((entry) => !needle || normalized(`${entry.fullName} ${(entry.documentation ?? []).join(' ')}`).includes(needle));
    const exactIndex = exact ? matches.findIndex((entry) => entry.fullName === exact) : -1;
    if (exactIndex > 0) {
      const [entry] = matches.splice(exactIndex, 1);
      matches.unshift(entry);
    }
    return matches.slice(0, Math.min(Math.max(limit, 1), 100));
  }

  eventRestrictions(query = '', limit = 50) {
    const needle = normalized(query.trim());
    const named = needle ? this.lookup(needle, 'event') : [];
    const candidates = named.length ? named.map(({ entry }) => entry) : this.dataset.events.filter((entry) => (
      !needle || normalized(`${entryIdentity('event', entry)} ${entry.name} ${(entry.documentation ?? []).join(' ')}`).includes(needle)
    ));
    return candidates
      .filter((entry) => hasSecurityMetadata(entry.metadata) || hasSecurityMetadata(entry.payload))
      .slice(0, Math.min(Math.max(limit, 1), 100));
  }
}

export async function loadStore(datasetPath) {
  if (datasetPath == null) return (await loadCatalog()).store('latest');
  const buffer = await readFile(datasetPath);
  const dataset = JSON.parse(gunzipSync(buffer));
  if (dataset?.schemaVersion !== 1) throw new Error('Unsupported API snapshot schema');
  const store = new WowApiStore(dataset);
  if (Object.values(store.categories).some((entries) => !Array.isArray(entries))) {
    throw new Error('Invalid API snapshot categories');
  }
  return store;
}

function matchesSnapshot(source, entry) {
  return source?.commit === entry.commit && source?.version === entry.clientVersion
    && source.patch === entry.version && source.build === entry.build
    && (source.channel ?? 'retail') === entry.channel;
}

function matchesCounts(expected, actual, fields) {
  if (expected === undefined) return true;
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) return false;
  return fields.every((field) => {
    if (!Object.hasOwn(expected, field)) return true;
    const count = expected[field];
    return Number.isSafeInteger(count) && count >= 0 && count === actual?.[field];
  });
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSourcePath(value) {
  // Generated source links append a repository-relative path to an exact commit.
  return typeof value === 'string' && value === value.trim()
    && !/[\\?#%\u0000-\u001f\u007f]/.test(value)
    && !/^[a-z][a-z\d+.-]*:/i.test(value)
    && value.split('/').every((component) => component !== '' && component !== '.' && component !== '..');
}

function isName(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isSearchableEntry(entry, widget = false) {
  return isRecord(entry) && isName(entry.name) && isSourcePath(entry.sourceFile)
    && (entry.fullName == null || isName(entry.fullName))
    && (entry.literalName == null || isName(entry.literalName))
    && (entry.inherits == null || (Array.isArray(entry.inherits) && entry.inherits.every(isName)))
    && (widget || entry.methods == null)
    && (entry.documentation == null || (Array.isArray(entry.documentation)
      && entry.documentation.every((line) => typeof line === 'string')))
    && (entry.namespace == null || typeof entry.namespace === 'string');
}

function isCallableEntry(api) {
  return isSearchableEntry(api) && (api.kind === 'function' || api.kind === 'method')
    && api.fullName != null && isRecord(api.metadata)
    && Array.isArray(api.arguments) && api.arguments.every(isRecord)
    && Array.isArray(api.returns) && api.returns.every(isRecord);
}

function requireUniqueIdentities(entries, kind, identify) {
  const identities = new Set();
  for (const api of entries) {
    const identity = identify(api);
    if (identities.has(identity)) throw new Error(`Duplicate API snapshot ${kind} identity: ${identity}`);
    identities.add(identity);
  }
}

function validateApiSnapshot({ dataset, categories }, entry) {
  const actual = {
    systems: dataset.systems.length, functions: 0, methods: 0, events: dataset.events.length,
    enumerations: dataset.enumerations.length, structures: dataset.structures.length, widgets: dataset.widgets.length,
  };
  for (const api of dataset.functions) {
    if (!isCallableEntry(api)) throw new Error('Invalid API snapshot callable entry');
    if (api.kind === 'function') actual.functions += 1;
    else actual.methods += 1;
  }
  for (const widget of dataset.widgets) {
    if (!isSearchableEntry(widget, true)
      || !Array.isArray(widget.methods) || widget.methods.some((method) => !isCallableEntry(method) || method.kind !== 'method')) {
      throw new Error('Invalid API snapshot widget entry');
    }
    requireUniqueIdentities(widget.methods, 'widget method', (method) => `${widget.name}:${method.name}`);
  }
  if ([dataset.systems, dataset.enumerations, dataset.structures].some((entries) => entries.some((api) => !isSearchableEntry(api)))
    || dataset.events.some((event) => !isSearchableEntry(event) || event.literalName == null)) {
    throw new Error('Invalid API snapshot entry');
  }
  for (const [kind, entries] of Object.entries(categories)) {
    requireUniqueIdentities(entries, kind, (api) => entryIdentity(kind, api));
  }
  if (!matchesCounts(dataset.stats, actual, API_STATS) || !matchesCounts(entry.stats, actual, API_STATS)) {
    throw new Error('API snapshot statistics do not match the stored entries or dataset manifest');
  }
}

function validateResourceIndex(resources, entry) {
  if (!Array.isArray(resources?.entries)) throw new Error('Invalid resource snapshot entries');
  const status = resources.coverage?.status;
  if ((status !== undefined && status !== 'complete' && status !== 'partial')
    || (entry.resourceCoverage !== undefined && entry.resourceCoverage !== status)) {
    throw new Error('Resource snapshot coverage does not match the dataset manifest');
  }
  const names = new Map(RESOURCE_COUNTS.map((kind) => [kind, new Set()]));
  for (const resource of resources.entries) {
    const category = names.get(resource?.kind);
    if (!category || typeof resource.name !== 'string' || !resource.name.trim()
      || typeof resource.sourceKind !== 'string' || !resource.sourceKind.trim()
      || !isSourcePath(resource.sourceFile)
      || !Number.isSafeInteger(resource.sourceLine) || resource.sourceLine < 1) {
      throw new Error('Invalid resource snapshot source record');
    }
    category.add(resource.name);
  }
  const actual = Object.fromEntries([...names].map(([kind, values]) => [kind, values.size]));
  if (!matchesCounts(resources.counts, actual, RESOURCE_COUNTS) || !matchesCounts(entry.resourceCounts, actual, RESOURCE_COUNTS)) {
    throw new Error('Resource snapshot counts do not match the stored entries or dataset manifest');
  }
}

export class DatasetCatalog {
  #apiLoads = new Map();
  #resourceLoads = new Map();

  constructor(manifest, manifestPath, cacheSize = 2) {
    if (manifest?.schemaVersion !== 1) throw new Error(`Unsupported dataset manifest schema: ${manifest?.schemaVersion}`);
    if (manifest.channel === undefined) throw new Error('Dataset manifest must declare its channel');
    channelProfile(manifest.channel);
    if (!Array.isArray(manifest.versions) || manifest.versions.length === 0) throw new Error('Dataset manifest has no versions');
    if (manifest.versions.some((entry) => !matchesChannel(entry?.clientVersion, manifest.channel))) throw new Error('Dataset manifest mixes client channels or contains an invalid version');
    if (manifest.versions.some(({ version, build, clientVersion }) => (
      typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)
      || typeof build !== 'string' || !/^\d+$/.test(build) || clientVersion !== `${version}.${build}`
    ))) throw new Error('Dataset manifest contains inconsistent version identities');
    if (new Set(manifest.versions.map(({ build }) => build)).size !== manifest.versions.length) {
      throw new Error('Dataset manifest contains duplicate build aliases');
    }
    if (!Number.isSafeInteger(cacheSize) || cacheSize < 0) throw new RangeError('Dataset cache size must be a non-negative safe integer');
    // History follows numeric patch order even when a custom manifest is listed newest first.
    const versions = [...manifest.versions].sort((left, right) => left.version.localeCompare(right.version, 'en-US', { numeric: true }));
    this.manifest = { ...manifest, versions };
    this.manifestPath = manifestPath;
    this.cacheSize = cacheSize;
    this.cache = new Map();
    this.resourceCache = new Map();
    this.entries = new Map(versions.map((entry) => [entry.version, { ...entry, channel: manifest.channel }]));
    if (this.entries.size !== versions.length) throw new Error('Dataset manifest contains duplicate versions');
    if (!this.entries.has(manifest.default)) throw new Error(`Dataset manifest default is unavailable: ${manifest.default}`);
  }

  listVersions() {
    return this.manifest.versions.map((entry) => ({ ...entry, channel: this.manifest.channel, default: entry.version === this.manifest.default }));
  }

  resolve(version = 'latest') {
    const requested = String(version ?? 'latest').trim();
    if (!requested || requested.toLowerCase() === 'latest' || requested.toLowerCase() === 'current') {
      return this.manifest.default;
    }
    if (this.entries.has(requested)) return requested;

    const clientMatch = this.manifest.versions.find((entry) => entry.clientVersion === requested || entry.build === requested);
    if (clientMatch) return clientMatch.version;

    const normalizedPatch = /^(\d+\.\d+)$/.test(requested) ? `${requested}.0` : null;
    if (normalizedPatch && this.entries.has(normalizedPatch)) return normalizedPatch;
    throw new Error(`Unsupported ${this.manifest.channel} version "${requested}". Call list_versions for valid values.`);
  }

  entry(version = 'latest') {
    return this.entries.get(this.resolve(version));
  }

  info(version = 'latest') {
    const selected = this.entry(version);
    return {
      schemaVersion: this.manifest.schemaVersion,
      channel: this.manifest.channel,
      default: this.manifest.default,
      selected,
      availableVersions: this.manifest.versions.length,
    };
  }

  versionsBetween(fromVersion, toVersion) {
    const from = this.resolve(fromVersion ?? this.manifest.versions[0].version);
    const to = this.resolve(toVersion ?? this.manifest.default);
    const fromIndex = this.manifest.versions.findIndex((entry) => entry.version === from);
    const toIndex = this.manifest.versions.findIndex((entry) => entry.version === to);
    if (fromIndex > toIndex) throw new Error(`from_version ${from} is newer than to_version ${to}`);
    return this.manifest.versions.slice(fromIndex, toIndex + 1).map((entry) => this.entry(entry.version));
  }

  datasetPath(entry) {
    if (this.manifestPath instanceof URL) return new URL(entry.file, this.manifestPath);
    return path.resolve(path.dirname(this.manifestPath), entry.file);
  }

  async #readSnapshot(key, cache, pending, read) {
    if (cache.has(key)) {
      const snapshot = cache.get(key);
      cache.delete(key);
      cache.set(key, snapshot);
      return snapshot;
    }
    if (pending.has(key)) return pending.get(key);

    const load = read();
    pending.set(key, load);
    try {
      const snapshot = await load;
      if (this.cacheSize > 0) {
        cache.set(key, snapshot);
        if (cache.size > this.cacheSize) cache.delete(cache.keys().next().value);
      }
      return snapshot;
    } finally {
      pending.delete(key);
    }
  }

  async lookupResources(query, { version = 'latest', ...options } = {}) {
    const entry = this.entry(version);
    if (!entry.resourceFile) {
      const store = await this.store(version);
      const { resources } = store.dataset;
      if (resources !== undefined || entry.resourceCounts !== undefined || entry.resourceCoverage !== undefined) {
        try {
          validateResourceIndex(resources, entry);
        } catch (error) {
          // Keep declarations usable while allowing a repaired resource index to be reread.
          if (this.cache.get(entry.version) === store) this.cache.delete(entry.version);
          throw error;
        }
      }
      return store.resources(query, options);
    }
    const resources = await this.#readSnapshot(entry.version, this.resourceCache, this.#resourceLoads, async () => {
      const file = this.datasetPath({ file: entry.resourceFile });
      const dataset = JSON.parse(gunzipSync(await readFile(file)));
      if (dataset?.schemaVersion !== 1 || !matchesSnapshot(dataset.source, entry)) {
        throw new Error('Resource snapshot does not match the selected API build');
      }
      validateResourceIndex(dataset.resources, entry);
      return dataset.resources;
    });
    return resourceMatches(resources, query, options);
  }

  async store(version = 'latest') {
    const entry = this.entry(version);
    return this.#readSnapshot(entry.version, this.cache, this.#apiLoads, async () => {
      const store = await loadStore(this.datasetPath(entry));
      if (!matchesSnapshot(store.dataset.source, entry)) throw new Error('API snapshot does not match the selected channel and build');
      validateApiSnapshot(store, entry);
      return store;
    });
  }
}

export async function loadBundledCatalogs(channel) {
  const channels = channel === undefined ? CHANNELS : [channel];
  return new Map(await Promise.all(channels.map(async (name) =>
    [name, await loadCatalog(undefined, { channel: name })])));
}

export async function loadCatalog(manifestPath, options = {}) {
  manifestPath ??= channelManifest(options.channel);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (options.channel && manifest?.channel !== options.channel) throw new Error('Manifest does not match the requested channel');
  const catalog = new DatasetCatalog(manifest, manifestPath, options.cacheSize ?? 2);
  for (const { version, commit, file } of catalog.manifest.versions) {
    if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/i.test(commit) || typeof file !== 'string' || !file.trim()) {
      throw new Error(`Dataset manifest entry ${version} is missing a valid source commit or API archive path`);
    }
  }
  return catalog;
}
