# Contributing

## Development setup

Use Node.js 20 or newer. From a source checkout, install the locked dependencies
and verify the catalogs already in Git.

```shell
npm ci --ignore-scripts
npm run check
```

`npm run check` runs the tests and a packaging dry run. For read-only inspection
of an installed server use `node src/cli.mjs --dataset-info` and
`node src/cli.mjs --list-versions` from its installation directory.

Generated snapshots and `data/manifest.json` are committed intentionally. Do not hand-edit them; change the extractor or its inputs and rebuild.

## Dataset changes

Refresh only when you intend to change the catalog. `npm run data:update`
updates a source checkout and rebuilds tracked files. The default is Retail
from Gethe's `live` branch. Forever uses `--channel forever` and the `forever`
branch. Follow the [build selection steps](docs/TECHNICAL_GUIDE.md#local-development)
to match an installed build or a specific full client version. The
`--allow-partial-resources` flag for Forever records the reviewed
EquipmentFlyout ambiguity. Review any new gaps before accepting them.

Keep `data/manifest.json` and `data/forever/manifest.json` separate. Each
manifest selects one canonical build per patch. Resolve `file` and
`resourceFile` relative to that manifest, including content hashes in paths.
Review diffs and new untracked archives. See [Forever support](docs/FOREVER.md)
for coverage and remaining in-client checks.

`npm run data:history` rebuilds API snapshots from upstream Git history. Use `--from` and `--to` with patch versions or full client builds to limit the range, and `--pinned` to retain manifest commits instead of selecting newer patch commits. Full-build bounds filter the chosen snapshot for each patch. For a superseded build, run `data:build` with that exact source checkout and a separate `--manifest`. The command requires a Gethe checkout at `.cache/wow-ui-source` and temporarily checks out historical commits under `.cache/`. If the cache is missing, follow the channel-specific clone command in the error. A history build writes catalog files even with `--pinned`.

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
