# Technical guide

For a quick introduction and coding-agent setup, see the [README](../README.md).

A standalone, version-aware Model Context Protocol server for the World of Warcraft Retail and Forever beta AddOn APIs. It ships pinned documentation snapshots inside the npm package, so users do **not** need VS Code, the `ketho.wow-api` extension, Lua, Git, WSL, or a live network connection after installation.

The archive contains retail patch snapshots from `10.0.0` onward, including Blizzard's secret-value and restricted-API metadata. Use `--dataset-info` for the bundled default build and `--list-versions` for the complete patch catalog. Every result identifies the selected patch and build so an LLM does not silently mix APIs from different versions.

One server exposes both Retail and Forever beta catalogs. Every single-build query requires `channel` (`retail` or `forever`) and `version`. `latest` means the latest bundled snapshot in the explicitly selected channel; it does not query a live service. Forever coverage begins with `1.60.1`.

```shell
npx -y wow-addon-api-mcp@latest
npx -y wow-addon-api-mcp@latest --dataset-info
npx -y wow-addon-api-mcp@latest --list-versions
```

Configure a single MCP server when developing for both games. Queries cannot fall back to another channel, and comparisons explicitly select both sides. Forever source documentation does not establish runtime availability for every API shared with Retail.

Upgrading from 0.4: the default server now requires per-call selectors. For compatibility with existing calls that omit them, start with `--channel retail` or `--channel forever`. This restricts the server to that game and preserves the default latest version; requests for the other game fail explicitly.

## Install

Node.js 20 or newer is required. The easiest Codex setup is:

```shell
codex mcp add wow-addon-api -- npx -y wow-addon-api-mcp@latest
```

Verify it with `codex mcp list`, then restart any already-running Codex session that should use it.

For a project-local Codex configuration, add this on macOS or Linux:

```toml
[mcp_servers.wow-addon-api]
command = "npx"
args = ["-y", "wow-addon-api-mcp@latest"]
```

On Windows:

```toml
[mcp_servers.wow-addon-api]
command = "cmd"
args = ["/c", "npx", "-y", "wow-addon-api-mcp@latest"]
```

Save the file as `.codex/config.toml` in the project. The same stdio command works with Claude Desktop and other MCP clients:

```json
{
  "mcpServers": {
    "wow-addon-api": {
      "command": "npx",
      "args": ["-y", "wow-addon-api-mcp@latest"]
    }
  }
}
```

Use `"command": "cmd"` and prefix the arguments with `"/c"` on Windows if the client does not resolve `npx` directly.

## What it knows

- Global and `C_` namespace functions, methods, arguments, returns, and documentation
- Frame events and payloads
- Enumerations and structures
- Blizzard `ScriptObject` widgets under public names such as `Frame` and `Button`
- Public methods discovered from intrinsic FrameXML widgets such as `AuraContainer` and `AuraButton`
- Raw API constraints including `SecretArguments`, `HasRestrictions`, `RequiresUnitAuraAccess`, `ConditionalSecretContents`, `NeverSecret`, and related fields
- The exact upstream client build, commit, and source file for each snapshot
- Supplementary source symbols, XML templates, mixins, named UI objects, and literal CVar/atlas references selected for the query's channel, with declaration/reference labels and source line links

The server exposes these tools:

| Tool | Purpose |
| --- | --- |
| `get_dataset_info` | Resolve a version and show its WoW build, upstream commit, and entry counts |
| `list_versions` | List both catalogs with exact builds and commits; optionally filter by channel |
| `lookup_api` | Exact lookup across functions, methods, events, enums, structures, widgets, and systems |
| `lookup_apis` | Look up up to eight names on one or two exact targets in one call, with structured matches and pinned sources |
| `search_api` | Ranked name and official-documentation search |
| `get_namespace` | List a namespace's functions, events, and types |
| `get_widget_methods` | Show direct and inherited widget methods |
| `get_enum` | Show an enum and its values |
| `get_event` | Show an event and its payload |
| `search_restrictions` | Find restricted functions, methods, and events. Use `kind: "event"` to filter to events |
| `compare_api` | Compare one exact API between two explicit channel/version pairs |
| `diff_versions` | List added, removed, and structurally changed APIs, optionally by kind or namespace |
| `get_api_history` | Show when an exact API appeared, disappeared, or changed |
| `lookup_resource` | Find exact supplementary resource names and their source declarations/references |
| `search_resources` | Search supplementary resource names with category filters and pagination |
| `lookup_engine_api` | Read a separately attributed, build-reviewed community engine contract |
| `get_migration_guidance` | Read sourced guidance for a legacy API and target build |
| `lookup_runtime_resource` | Query an optional local snapshot for CVar defaults, atlas geometry, symbol types, or localized strings |

All single-version query tools require `channel` and `version`. A version can be a patch (`12.1.0` or `12.1`), full client version or build number returned by `list_versions`, or explicit `latest`. Pin a full client version when developing against a specific installed build.

`search_restrictions` lists callable matches first, followed by events within the same result limit. Use `kind: "event"` when browsing event restrictions with a broad query.

For example, call `lookup_api` with either of these argument objects:

```json
{"name":"C_UnitAuras.GetAuraDataByIndex","channel":"retail","version":"latest"}
```

```json
{"name":"C_UnitAuras.GetAuraDataByIndex","channel":"forever","version":"latest"}
```

`compare_api` and `diff_versions` require `from_channel`, `from_version`, `to_channel`, and `to_version`. They can compare builds within one game or across games:

```json
{"name":"C_GamepadTargeting.Enable","from_channel":"retail","from_version":"latest","to_channel":"forever","to_version":"latest"}
```

Across games, added/removed means present only in the target/source catalog; it does not establish a chronological API change. `get_api_history` requires one `channel` and accepts optional `from_version` and `to_version` bounds. It never mixes game histories.

For a large `diff_versions` result, repeat the same targets and filters with the returned `nextOffset` as `offset`. The structured response reports total changes, matching changes, and the current page. A null `nextOffset` marks the final page.

For Codex projects, an `AGENTS.md` instruction can make the intended targets explicit:

> This addon targets Retail and Forever. Discover available builds with `list_versions`, then specify channel and version on every build-specific WoW MCP call. Check shared APIs against both target builds and preserve their restriction metadata. Do not assume the same API behaves identically across games.

Supplementary tools require `query`, `channel`, and `version`, and accept optional `kind` (`symbol`, `template`, `mixin`, `frame`, `cvar`, or `atlas`), `limit`, and `offset`. Follow `nextOffset` to retrieve more matches. For example, use `lookup_resource` with `query: "BackdropTemplate"`, `kind: "template"`, `channel: "retail"`, and `version: "latest"` to inspect inheritance and attached mixins.

Bundled Retail patches have supplementary resource archives. Snapshots from `10.0.0` through `10.2.7` report partial coverage with explicit missing or ambiguous include paths. Check the per-build coverage status returned by resource tools. Complete extraction of the selected source graph covers source declarations and references. Resource archives load separately on demand, so API history queries do not inflate them.

Forever resources use the Mainline family and Camelot game filters. The initial beta resource archive reports partial coverage because `Blizzard_FrameXML/Camelot/EquipmentFlyout.xml` refers to `EquipmentFlyout.lua`, which exists at both the sibling and addon-root locations. Results retain the exact issue rather than guessing which include wins. Generated API documentation extraction is unaffected. See [the Forever audit](FOREVER.md).

Definitions come from source, not execution: call-site references do not establish engine signatures or addon-safe access. Parameter names on Lua definitions do not establish types, optionality, or returns. XML child names containing `$parent` are patterns, and template children are not automatically instantiated global frames. CVar and atlas source results are usage references rather than complete registries or defaults. See [the source audit](SOURCE_AUDIT.md) for scope and remaining gaps.

The curated layer documents `CreateFrame`, `hooksecurefunc`, `issecurevariable`, and `issecure`, plus `UnitAura` migration guidance. It applies only to reviewed Retail build `12.1.0.69587`. Pass that full build to `lookup_engine_api` or `get_migration_guidance` even if the generated catalog carries a newer snapshot of that patch. The response labels community evidence and indicates when generated data for the exact build is unavailable. `lookup_api` and `lookup_apis` use applicable curated contracts for missing declarations within a matching generated snapshot. When that snapshot is unavailable, the lookup error points to the dedicated curated tools. Search, history, and diffs describe generated documentation coverage. Curated records include immutable source revisions, attribution, and their separate CC BY-SA 4.0 license.

### Query both clients together

Resolve your exact versions with `get_local_client_builds` or `list_versions`. Then pass the name list and the channel/version pairs to `lookup_apis`:

```json
{
  "names": ["UnitStat", "C_UnitAuras.GetAuraDataByIndex", "PLAYER_LOGIN"],
  "targets": [
    {"channel": "retail", "version": "12.1.7.71401"},
    {"channel": "forever", "version": "1.60.1.71346"}
  ]
}
```

Each result marks `found`, `short_name_only`, `curated`, or `missing`. The batch returns up to five matches per name and reports the total. Use a qualified name to disambiguate short-name candidates. Clients that read structured MCP responses can use `structuredContent.targets` directly.

For function lookups without an exact declaration, `lookup_api` and `lookup_apis` also check exact symbol matches in the selected build’s FrameXML index. The catalog status stays separate from the source result. For example, `C_LFGList.GetApplicants` can return `missing` for Retail and still link to a Blizzard call site. The source evidence includes the file, line, and pinned link for up to three records, plus the total and index coverage. Empty or unavailable results leave runtime availability undetermined. Use `lookup_resource` for additional matches and coverage details.

Widget method queries accept either `FontString:SetSpacing` or `FontString.SetSpacing`. An unambiguous Blizzard ScriptObject name also works, such as `SimpleSliderAPI.SetOrientation` or `SimpleSlider.SetOrientation`. Results retain the canonical Lua method identity and its original owner. Exact namespaced API declarations retain priority over widget spelling aliases.

When an intrinsic widget has no cataloged direct methods, `get_widget_methods`
can show the ordinary XML mixin binding and link to matching Lua method
definitions from the same build. These source references provide neither
callable signatures nor runtime availability. The section reports coverage
when the source records are incomplete.

Exact method matches for `GetLeft`, `GetTop`, and `SetPoint` can include coordinate evidence, including matches reached through widget aliases. `lookup_api` displays a note and `lookup_apis` includes `coordinateEvidence` on the match. The `field` names the affected return value or arguments. `framexml_usage` links to a same-build Blizzard example and explains the coordinate conversion it supports. `unverified` indicates that the selected build and source commit have no reviewed example. Use the API entry for the declared signature and restriction metadata.

Pass `source_names` to `diff_versions` to compare FrameXML evidence for up to eight exact names across the same selected builds. For example, add `"source_names": ["C_LFGList.GetApplicants"]` to an ordinary diff request. Each entry in `structuredContent.sourceComparisons` distinguishes generated Blizzard documentation, other exact catalog entries, and absent declarations on each side. FrameXML matches remain separate from the catalog change counts and do not establish signatures, restrictions, or runtime availability.

## Optional local runtime observations

The package includes a small `WowApiSnapshot` addon for explicitly requested names. It collects CVar defaults and flags, atlas dimensions and UV coordinates, symbol types, and opt-in localized strings. It omits current CVar settings and does not enumerate all globals. Follow the [collector instructions](../tools/WowApiSnapshot/README.md), save its JSON locally, and add the snapshot to your MCP command:

```shell
npx -y wow-addon-api-mcp@latest --runtime-data /absolute/path/snapshot.json
```

Alternatively set `WOW_API_RUNTIME_DATA` to one path. Repeat `--runtime-data` to load snapshots for both games or multiple builds/locales in the same process:

```shell
npx -y wow-addon-api-mcp@latest --runtime-data /absolute/path/retail.json --runtime-data /absolute/path/forever.json
```

Explicit file arguments override the environment variable. `lookup_runtime_resource` requires `channel` and `version` with an exact catalog build match. Pass `locale` when the answer must match a particular locale; it is required when multiple locales match the selected build. Duplicate snapshots for the same channel/build/locale are rejected. Results distinguish unrequested, missing, failed, and found names. They are observations from that client session, not guaranteed contracts or permission to redistribute captured content. No Ketho or Wago runtime dumps are bundled. The collector core is tested offline; its UI and game-specific behavior still require [in-client validation](VALIDATION.md).

The CLI inventory commands `--dataset-info` and `--list-versions` can inspect catalogs while a configured observation file is missing or invalid. Starting the MCP server still validates its observation files.

For a Forever observation, set `channel: "forever"` on the tool call. The collector identifies supported `1.60.x` builds separately from Retail, and imports require the selected channel as well as the exact build and requested locale. Curated engine contracts and migration guidance remain limited to their reviewed Retail build; they are not extrapolated to Forever.

For an old-addon migration, a useful LLM workflow is:

1. Call `list_versions` and choose the source and target channel/build pairs.
2. Use `compare_api` for APIs the addon already calls, specifying both pairs.
3. Use a namespace-filtered `diff_versions` to discover related changes.
4. Use `get_api_history` when documentation coverage changed, and `get_migration_guidance` for separately sourced replacement guidance.
5. Query each target channel/build explicitly and preserve all returned restriction metadata.

Check the installed data without starting an MCP session:

```shell
npx -y wow-addon-api-mcp@latest --dataset-info
npx -y wow-addon-api-mcp@latest --list-versions
```

## How freshness works

```mermaid
flowchart LR
    A["Gethe/wow-ui-source live + forever"] --> B["Scheduled refresh every 6 hours"]
    B --> C["Parse and validate generated docs + intrinsic FrameXML"]
    C --> D["Update each channel's patch snapshot and manifest"]
    D --> E["Reviewable data/version pull request"]
    E --> F["Test and publish npm release with provenance"]
    F --> G["npx users receive the new pinned archive"]
```

The parser evaluates a deliberately small, non-executing subset of Lua table syntax. It never runs Blizzard Lua. Builds fail if the source becomes structurally incompatible, shrinks unexpectedly, loses expected security metadata, or fails the MCP integration tests. The compressed snapshots are deterministic, so the refresh workflow opens a pull request only when pinned source content or provenance changes. A new patch adds a snapshot; a later build in the current patch replaces that patch's canonical snapshot without blending its entries with another version.

The official Blizzard documentation tables mirrored by Gethe are the API authority. The public widget-name conventions are adapted from [Ketho/vscode-wow-api](https://github.com/Ketho/vscode-wow-api), while the MCP query model was informed by [spartanui-wow/wow-api-mcp](https://github.com/spartanui-wow/wow-api-mcp). Neither project nor VS Code is required at build or runtime.

## Local development

The commands in this section run from a source checkout.

Run the local checkout with `node src/cli.mjs` after `npm ci`. In your MCP
client, set the command to the Node executable and pass the absolute path to
`src/cli.mjs` as its argument.

Set `WOW_INSTALL_ROOT` to the Windows World of Warcraft installation directory
containing `.build.info`, `_retail_` and `_forever_`. Call
`get_local_client_builds` to compare the launcher's active Retail and Forever
versions with the catalog. For an exact match, pass the returned
`installedVersion` to build-specific lookups. If the build is missing, the
report shows the latest catalog version and commit. If the installed build
is newer within the same patch, `catalogHint` explains that the catalog needs
a matching snapshot. The report uses
launcher metadata and an executable presence check. `exact_match` describes a
catalog match to the launcher metadata. Clients can read the same rows from
`structuredContent.clients`. Run the following with `WOW_INSTALL_ROOT` set
to refresh only when the upstream source matches the launcher build exactly.

```shell
npm run data:update -- --channel retail --match-installed
npm run data:update -- --channel forever --match-installed --allow-partial-resources
```

Use `--client-version` with a full version to select the same guard without a
local installation. If the branch tip is a different build, the catalog
stays unchanged. Build from a matching source revision with
`build-dataset.mjs --source ... --client-version ...`. Use a separate
`--manifest` to build a retired hotfix of the same patch for analysis.
The canonical manifest holds one build per patch. Restart the MCP
connection after a successful refresh so it loads the new manifest.

```shell
npm ci
npm run data:update
npm test
npm run pack:check
```

`data:update` maintains an ignored checkout at `.cache/wow-ui-source`, rebuilds the current retail snapshot under `data/retail/` and its resource archive under `data/resources/`, and updates `data/manifest.json`. To build from an existing checkout instead:

```shell
node scripts/build-dataset.mjs --source /path/to/wow-ui-source
```

Use a clean Git checkout for source extraction. A supplied `--client-version`
must agree with the source revision. Builds acquire a lock for the target
manifest. After a forced interruption, verify the process has stopped,
then remove its stale `<manifest>.lock` and any `<manifest>.tmp` or
`<archive>.tmp` files created by that build. Rebuild the catalog from the
pinned source before using it. The manifest switches only after both archives
are ready. If a patch is rebuilt with different content, the builder writes a
new archive path so the previous manifest remains readable throughout the
build. A differing existing archive at an explicit `--output` path requires
choosing a new output path. Review superseded archives separately once readers
have switched manifests so unreferenced files do not accumulate in packages.

Forever uses `.cache/wow-ui-forever` and a separate manifest and archives under `data/forever/`. Its known ambiguous include requires explicit partial-resource extraction:

```shell
npm run data:update -- --channel forever --allow-partial-resources
node scripts/build-dataset.mjs --channel forever --source /path/to/forever-source --allow-partial-resources
```

Maintainers can deterministically rebuild the historical archive from the upstream Git history:

```shell
npm run data:history
node scripts/build-history.mjs --from 11.0.0 --to 12.1.0
node scripts/build-history.mjs --pinned --resources --allow-partial-resources
```

History builds default to API-only and select the newest upstream source
commit explicitly labeled for each patch family in the selected channel.
Add `--channel forever` to use Forever history. `--pinned` uses existing
manifest commits and fetches branch history only if a selected commit is absent
from the source checkout. A partial clone may still need to retrieve the
selected commit's tree or file contents. `--resources` includes resource
extraction. Partial resource extraction requires the explicit flag and records
its gaps. See [CONTRIBUTING.md](../CONTRIBUTING.md) for change guidance and
[docs/PUBLISHING.md](PUBLISHING.md) for the one-time npm/GitHub setup.

## Scope and attribution

This package targets retail patch families from 10.0.0 onward and Forever beta 1.60.x in separate channels. It stores one canonical source snapshot per supported patch family, not every hotfix build. Classic Era and other Classic-family datasets are not shipped. Community contracts are labeled separately from Blizzard documentation and do not override its restrictions. Code is Apache-2.0; curated documentation is CC BY-SA 4.0 with record-level attribution. Upstream Blizzard material retains its own rights; attribution is not a blanket redistribution grant.

World of Warcraft and Blizzard Entertainment are trademarks or registered trademarks of Blizzard Entertainment, Inc. This project is not affiliated with or endorsed by Blizzard Entertainment. See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
