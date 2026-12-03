import { withResourceLink } from './formatters.mjs';

const lookupLimit = 100;
const mixinLimit = 4;
const methodLimit = 20;
const heading = '### FrameXML mixin evidence';

export async function intrinsicMixinEvidence(catalog, info, widget) {
  if (widget.kind !== 'Intrinsic' || widget.methods.some((method) => method.owner === widget.name)) return '';

  const lookup = (name, kind) => catalog.lookupResources(name, {
    version: info.clientVersion, kind, exact: true, limit: lookupLimit,
  });
  try {
    const resources = await lookup(widget.name, 'frame');
    if (!resources.available) return `${heading}\n\nNo source archive is available for this build.`;
    const declaration = resources.entries.find((entry) => entry.sourceKind === 'framexml-declaration'
      && entry.name === widget.name && entry.sourceFile === widget.sourceFile && entry.metadata?.intrinsic === 'true');
    // Only the ordinary XML mixin attribute belongs to this evidence. A
    // secureMixin attribute or a nested Mixins element has different rules.
    const binding = declaration?.metadata?.mixin;
    const mixins = typeof binding === 'string'
      ? [...new Set(binding.split(',').map((name) => name.trim()).filter((name) => /^[A-Za-z_]\w*$/.test(name)))]
      : [];
    if (!mixins.length) {
      return `${heading}\n\nNo ordinary XML mixin binding was found in the returned source records. Coverage: ${resources.coverage?.status ?? 'unknown'}.`;
    }

    const sourceUrl = withResourceLink(declaration, info.commit).sourceUrl;
    const notes = await Promise.all(mixins.slice(0, mixinLimit).map(async (mixin) => {
      const { entries, nextOffset } = await lookup(mixin, 'mixin');
      const definitions = entries.filter((entry) => entry.sourceKind === 'framexml-definition'
        && entry.name === mixin && typeof entry.metadata?.method === 'string');
      return [
        `#### ${mixin}`,
        ...(definitions.length ? definitions.slice(0, methodLimit).map((entry) => (
          `- ${entry.metadata.method}: ${withResourceLink(entry, info.commit).sourceUrl}`
        )) : ['No method definitions were found in the returned source records.']),
        ...(definitions.length > methodLimit || nextOffset != null ? [`Use lookup_resource for more ${mixin} source results.`] : []),
      ].join('\n');
    }));
    return [
      heading,
      `XML mixin declaration (coverage: ${resources.coverage?.status ?? 'unknown'}): ${sourceUrl}`,
      'These are source definitions for the named mixins. Runtime availability and callable signatures require separate evidence.',
      ...notes,
      ...(mixins.length > mixinLimit ? ['Use lookup_resource for the full XML binding.'] : []),
    ].join('\n\n');
  } catch {
    return `${heading}\n\nThe source archive could not be read or validated.`;
  }
}
