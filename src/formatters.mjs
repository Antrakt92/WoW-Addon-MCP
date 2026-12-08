import { channelProfile } from './channels.mjs';

function title(entryKind, entry) {
  return entry.fullName ?? entry.literalName ?? entry.name ?? entryKind;
}

export function datasetLabel(entry) {
  return `${channelProfile(entry.channel).label} ${entry.version} build ${entry.build} (${entry.clientVersion}; commit ${entry.commit})`;
}

function section(label, value) {
  if (value == null || value === '' || (Array.isArray(value) && value.length === 0) || (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0)) return '';
  const body = typeof value === 'string' ? value : `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``;
  return `\n### ${label}\n\n${body}\n`;
}

function typeOf(value) {
  const base = value.Type ?? 'unknown';
  const container = value.InnerType ? `${base}<${value.InnerType}>` : base;
  return `${container}${value.Nilable ? '?' : ''}`;
}

function methodField(value) {
  const { Name, Type, InnerType, Nilable, ...metadata } = value;
  const flags = Object.keys(metadata).length ? ` ${JSON.stringify(metadata)}` : '';
  return `${Name ? `${Name}: ` : ''}${typeOf(value)}${flags}`;
}

function formatMethod(method) {
  const argumentsText = method.arguments.map(methodField).join(', ');
  const returnsText = method.returns.length > 0
    ? ` -> ${method.returns.map(methodField).join(', ')}`
    : '';
  const metadata = Object.keys(method.metadata).length > 0 ? ` ${JSON.stringify(method.metadata)}` : '';
  return `${method.fullName}(${argumentsText})${returnsText}${metadata}`;
}

export function formatEntry(entryKind, entry, sourceCommit) {
  const lines = [`## ${title(entryKind, entry)}`, '', `Kind: ${entryKind}`];
  if (entry.namespace) lines.push(`Namespace: ${entry.namespace}`);
  if (entry.owner) lines.push(`Owner: ${entry.owner}`);
  if (entry.inherits?.length) lines.push(`Inherits: ${entry.inherits.join(', ')}`);
  if (entryKind === 'widget' && entry.uncatalogedParents?.length) {
    lines.push(`Inherited method coverage is partial. No catalog entry was found for ${entry.uncatalogedParents.join(', ')}.`);
  }
  if (entry.sourceKind) lines.push(`Source kind: ${entry.sourceKind}`);
  if (entry.documentation?.length) lines.push('', entry.documentation.join('\n\n'));
  lines.push(section('Arguments', entry.arguments), section('Returns', entry.returns), section('Payload', entry.payload), section('Fields', entry.fields), section('Methods', entry.methods?.map(formatMethod).join('\n')), section('Metadata', entry.metadata));
  lines.push(`\nSource: https://github.com/Gethe/wow-ui-source/blob/${sourceCommit}/${entry.sourceFile}`);
  return lines.filter((line) => line !== '').join('\n').trim();
}

export function formatMatches(matches, info) {
  const header = `Dataset: ${datasetLabel(info)}\n\n`;
  if (matches.length === 0) return `${header}No matching WoW API entries found.`;
  const note = matches.every((match) => match.matchType === 'short-name')
    ? 'Only short-name matches were found. These qualified APIs do not establish that a global with the requested name exists. Use lookup_resource for Blizzard source references.\n\n' : '';
  return `${header}${note}${matches.map(({ entryKind, entry }) => formatEntry(entryKind, entry, info.commit)).join('\n\n---\n\n')}`;
}

export function withResourceLink(entry, commit) {
  return {
    ...entry,
    sourceUrl: `https://github.com/Gethe/wow-ui-source/blob/${commit}/${entry.sourceFile}#L${entry.sourceLine}`,
  };
}

export function formatApiSourceEvidence(evidence, heading = '### FrameXML evidence') {
  const { status, coverage, totalMatches, matches } = evidence;
  const summary = {
    source_matches: `${totalMatches} exact symbol matches in the source index (coverage: ${coverage}). Showing ${matches.length}.`,
    no_source_match: `No exact symbol match in the source index (coverage: ${coverage}).`,
    source_unavailable: 'No source archive is available for this snapshot.',
    source_error: 'The source archive could not be read or validated. Use lookup_resource for details.',
  }[status];
  return [heading, summary,
    ...matches.map(({ sourceKind, sourceUrl }) => `- ${sourceKind}: ${sourceUrl}`),
    'Runtime availability, signatures and restrictions require separate evidence.',
  ].join('\n');
}

export function formatResources(result, info) {
  const header = `Dataset: ${datasetLabel(info)}\n\n`;
  if (!result.available) return `${header}Supplementary resources were not collected for this snapshot. This does not establish that a resource was absent from that client.`;
  const entries = result.entries.map((entry) => withResourceLink(entry, info.commit));
  const partial = result.coverage?.status === 'partial' ? 'Partial source coverage: inspect coverage.issues. Missing results do not establish absence.\n\n' : '';
  return `${header}${partial}Blizzard source inventory: declarations and references, not a runtime availability or safety guarantee. Parameter names do not establish types, optionality, or returns. CVar and atlas entries are usage references, not complete registries.\n\n${JSON.stringify({ ...result, entries }, null, 2)}`;
}

export function formatNamespace(namespace, result, info) {
  const names = (entries) => entries.map((entry) => entry.fullName ?? entry.literalName ?? entry.name);
  const header = `Dataset: ${datasetLabel(info)}\n\n# ${namespace}`;
  const detail = section('Systems', names(result.systems)) + section('Functions and methods', names(result.functions))
    + section('Events', names(result.events)) + section('Types', names(result.types));
  return detail ? `${header}\n${detail}`.trim()
    : `${header}\n\nNo matching namespace in the selected catalog. Use search_api for partial names.`;
}

export function formatVersions(entries) {
  return [`# Supported ${entries[0]?.channel ?? 'retail'} versions (${entries.length})`, '', ...entries.map((entry) => {
    const date = typeof entry.commitDate === 'string' && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(entry.commitDate)
      && Number.isFinite(Date.parse(entry.commitDate)) ? entry.commitDate.slice(0, 10) : 'date unavailable';
    return `- ${entry.version}${entry.default ? ' (latest)' : ''}: client ${entry.clientVersion}, build ${entry.build}, ${date}, commit ${entry.commit}`;
  })].join('\n');
}

export function formatComparison(result) {
  const lines = [`# API comparison: ${datasetLabel(result.from)} → ${datasetLabel(result.to)}`, '', 'Changes describe the generated documentation catalog, not independently verified runtime introduction or removal. Use get_migration_guidance for separately sourced replacements.', ''];
  if (result.from.channel !== result.to.channel) lines.push('Cross-channel comparison: added/removed means present only in the target/source catalog, not a chronological API change.', '');
  if (result.comparisons.length === 0) return `${lines.join('\n')}No exact matching entry exists in either version.`;
  for (const comparison of result.comparisons) {
    lines.push(`## ${comparison.identity}`, '', `Kind: ${comparison.entryKind}`, `Status: ${comparison.status}`);
    if (comparison.status === 'changed' || comparison.status === 'removed') lines.push(section('Before', comparison.before));
    if (comparison.status === 'changed' || comparison.status === 'added') lines.push(section('After', comparison.after));
  }
  return lines.join('\n').trim();
}

export function formatVersionDiff(result) {
  const lines = [
    `# Version diff: ${datasetLabel(result.from)} → ${datasetLabel(result.to)}`,
    '',
    'Changes describe generated documentation coverage; missing entries do not independently establish runtime removal.',
    ...(result.from.channel !== result.to.channel
      ? ['Cross-channel comparison: added/removed means present only in the target/source catalog, not a chronological API change.']
      : []),
    `Changes: ${result.total} (added ${result.counts.added}, removed ${result.counts.removed}, changed ${result.counts.changed})`,
    `Showing ${result.changes.length} of ${result.matching} matching ${result.filters.change === 'all' ? '' : result.filters.change + ' '}entries (offset ${result.offset}).`,
    '',
    ...result.changes.map((entry) => `- [${entry.status}] ${entry.entryKind}: ${entry.identity}`),
  ];
  if (result.nextOffset !== null) lines.push('', `Next page: offset ${result.nextOffset} with the same targets and filters.`);
  if (result.sourceComparisons?.length) {
    const declarations = {
      blizzard_documentation: 'exact Blizzard documentation entry',
      catalog_only: 'exact catalog entry with separate source provenance',
      not_cataloged: 'no exact catalog entry',
    };
    lines.push('', '## FrameXML evidence for requested names', 'This evidence is independent of the catalog diff counts.');
    for (const { name, from, to } of result.sourceComparisons) {
      lines.push('', `### ${JSON.stringify(name)}`,
        formatApiSourceEvidence(from.sourceEvidence, `#### From · ${declarations[from.declaration]}`),
        formatApiSourceEvidence(to.sourceEvidence, `#### To · ${declarations[to.declaration]}`));
    }
  }
  return lines.join('\n');
}

export function formatHistory(result) {
  const lines = [
    `# API history: ${result.name}`,
    '',
    `Range: ${datasetLabel(result.from)} → ${datasetLabel(result.to)}`,
    'Transitions describe generated documentation coverage, not independently verified runtime lifecycle.',
    '',
  ];
  for (const transition of result.transitions) {
    const matches = transition.matches.length ? transition.matches.map((match) => `${match.entryKind}:${match.identity}`).join(', ') : 'none';
    lines.push(`- ${transition.version.version} build ${transition.version.build}: ${transition.status} (${matches})`);
  }
  return lines.join('\n');
}
