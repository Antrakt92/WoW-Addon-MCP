# Contributing

## Development setup

Use Node.js 20 or newer:

```shell
npm ci
npm run data:update
npm test
npm run pack:check
```

Generated snapshots and `data/manifest.json` are committed intentionally. Do not hand-edit them; change the extractor or its inputs and rebuild.

## Dataset changes

`npm run data:update` refreshes only the current retail patch from Gethe's `live` branch. When Blizzard starts a new patch family, the build adds a new `data/retail/<patch>.json.gz` entry and makes it the manifest default. A later build in that patch replaces the same canonical snapshot.

`npm run data:update -- --channel forever --allow-partial-resources` refreshes Forever beta from Gethe's `forever` branch into the separate `data/forever/` manifest and archives. The explicit partial-resource flag records the known EquipmentFlyout include ambiguity; tests reject unreviewed additional gaps. Never insert Forever versions into the Retail manifest. See [Forever support](docs/FOREVER.md) for the supported client family and remaining in-client checks.

`npm run data:history` rebuilds API snapshots from upstream Git history. Use `--from` and `--to` with patch versions or full client builds to limit the range, and `--pinned` to retain manifest commits instead of selecting newer patch commits. Full-build bounds filter the chosen snapshot for each patch. For a superseded build, run `data:build` with that exact source checkout and a separate `--manifest`. The command requires the Gethe repository at `.cache/wow-ui-source` and temporarily checks out historical commits under `.cache/`.

History builds accept `--channel forever`, using `.cache/wow-ui-forever` and the Forever manifest. History and latest selection remain local to each channel.

Add `--resources` to history builds to generate separate resource archives. Historical missing/ambiguous includes require `--allow-partial-resources`, which records explicit coverage issues. Strict extraction remains the default for current refreshes. A direct `build-dataset.mjs --api-only` build avoids supplementary extraction and preserves existing resource metadata only for the same source commit. API and resource archives must agree on source provenance.

Curated contracts in `data/curated/` require immutable source revisions, attribution, a documented license, and an explicitly reviewed client build. Do not extend applicability automatically during a refresh. Keep runtime observations separate from contracts and never infer API removal solely from absence in generated documentation. See [validation scope](docs/VALIDATION.md) before claiming game-client compatibility.

Keep transformations lossless unless a field is only structural. New Blizzard metadata should remain visible in the normalized entry's `metadata`, argument, return, payload, or field object. Add a focused regression test when an upstream schema change requires parser work.

Extraction must remain deterministic. It may use pinned upstream commit metadata, but must not put the current clock time or local paths into a dataset. Historical snapshots must never be combined into one store; version selection happens before a query is executed.

## Pull requests

- Keep changes narrowly scoped.
- Include generated snapshots only when extraction output changes.
- Run `npm test` and `npm run pack:check`.
- Do not weaken freshness or security-metadata assertions to accept incomplete output.
