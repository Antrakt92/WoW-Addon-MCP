# Changelog

## 0.9.9 — 2026-12-24

### Catalog updates

- Forever now matches `1.60.1.71619`. Update queries pinned to `1.60.1.71542`, which this snapshot replaces. Retail stays on `12.1.7.71586`.
- The Forever API declarations are unchanged. The resource index now reflects the network settings changes in FrameXML. The reviewed references for `GetLeft`, `GetTop` and `SetPoint` point to the new build. Forever resource coverage remains partial because of the ambiguous EquipmentFlyout include.

### Dependencies

- The release lockfile updates Hono from 4.13.23 to 4.13.28, which includes the fix for [GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m). The affected AWS Lambda adapters are outside this server’s stdio transport.
- Updated `@modelcontextprotocol/sdk` from 1.32.2 to 1.32.3 and `@hono/node-server` from 2.1.11 to 2.1.13 to retain Node.js 20 compatibility. The lockfile also refreshes `express-rate-limit`, `ip-address`, `jose` and `qs`.
- The upstream-only workflows now skip install scripts, pin npm 12.2.3 for publishing and update `peter-evans/create-pull-request` from 8.1.3 to 8.1.4.

### Upgrade

Download the package, matching lockfile and `SHA256SUMS.txt` from this GitHub release. Follow the [installation and checksum instructions](docs/PUBLISHING.md), then start a fresh MCP connection and check `get_local_client_builds`.

## 0.9.8 — 2026-12-21

### Fixed

- When a catalog changes on disk, `list_versions` and `get_local_client_builds` now flag the change in the catalog generation line. They also warn if the manifest cannot be verified. The current connection keeps its original snapshots so a single session cannot silently mix versions.
- `get_event` now identifies the literal name to register when the query uses an alias or different capitalization. For example, both `UnitAura` and `unit_aura` point to `UNIT_AURA`.

### Catalog updates

- Retail now targets `12.1.7.71586` and Forever targets `1.60.1.71542`. Both snapshots retain reviewed FrameXML references for `GetLeft`, `GetTop` and `SetPoint`.
- These builds replace the previous snapshots for the same patches. Update pinned queries that still use Retail `12.1.7.71423` or Forever `1.60.1.71427`. Forever resource coverage remains partial because of the ambiguous EquipmentFlyout include.

### Upgrade

Download the package, matching lockfile and `SHA256SUMS.txt` from this GitHub release. Follow the [installation and checksum instructions](docs/PUBLISHING.md), then start a fresh MCP connection and check `get_local_client_builds`.

## 0.9.7 — 2026-12-15

### Fixed

- Combined restriction searches now show a named event ahead of functions that only mention it. For example, searching for `UnitAura` with a limit of one returns `UNIT_AURA`. Exact function matches still take priority.
- The `--dataset-info` and `--list-versions` commands now read the catalog directly, avoiding server initialization when inspecting builds.

### Catalog updates

- Forever now targets `1.60.1.71427`. The source export changed only its version marker since `1.60.1.71346`. The API declarations are unchanged and FrameXML resource coverage remains partial. Retail stays at `12.1.7.71423`.

### Upgrade

Download the package, matching lockfile and `SHA256SUMS.txt` from this GitHub release. Follow the [installation and checksum instructions](docs/PUBLISHING.md), then start a fresh MCP connection.

## 0.9.6 — 2026-12-13

### Setup and API lookups

- Updated the setup guide and tested the examples for selecting Retail or Forever, checking installed builds and looking up APIs across both channels.
- When a history build cannot find its source checkout, it now prints the expected directory and the clone command for the selected channel.

### Catalog verification

- CI validates the pinned source commits and fetches the public UI sources without a workflow credential. It checks each downloaded revision before rebuilding the catalog.
- The bundled builds remain Retail `12.1.7.71423` and Forever `1.60.1.71346`. This maintenance release keeps the existing MCP tool contracts.

### Upgrade

Download the package, matching lockfile and `SHA256SUMS.txt` from this GitHub release. Follow the [installation and checksum instructions](docs/PUBLISHING.md), then start a fresh MCP connection.

## 0.9.5 — 2026-12-12

### Catalog updates

- Retail now targets `12.1.7.71423` for API lookups and FrameXML searches. The coordinate references for `GetLeft`, `GetTop` and `SetPoint` were checked against this build. Forever targets `1.60.1.71346`.

### Fixed

- Reject blank declaration names, malformed event names and invalid method or inheritance lists when loading a snapshot. This prevents a broken entry from being cached and disrupting later searches. After replacing a damaged snapshot, retry the lookup on the same connection.

### Upgrade

Download the package, matching lockfile and `SHA256SUMS.txt` from this GitHub release. Follow the [installation and checksum instructions](docs/PUBLISHING.md), then start a fresh MCP connection.

## 0.9.4 — 2026-12-11

### Catalog updates

- Update the exact Retail API and FrameXML snapshots to `12.1.7.71401`, with reviewed coordinate evidence. The exact Forever snapshot is `1.60.1.71346`.

### Fixed

- `get_local_client_builds` explains when the installed build is newer than the latest snapshot for the same patch. It still reports `build_not_cataloged` until the catalog contains the exact build.
- Reject invalid source paths in API and FrameXML resource snapshots before returning source links. API lookups remain available when only the resource index is damaged.
- Attach intrinsic widget mixins to the correct XML element when a definition contains nested frames, comments, or self-closing tags.

### Upgrade

Download the package, matching lockfile and `SHA256SUMS.txt` from this GitHub release. Follow the [installation and checksum instructions](docs/PUBLISHING.md), then start a fresh MCP connection.

## 0.9.3 — 2026-12-09

### Catalog updates

- Add the exact Forever `1.60.1.71346` API and FrameXML snapshots, including reviewed coordinate evidence. Retail continues to use `12.1.7.71319`; `get_local_client_builds` reports newer installed builds separately.

### Fixed

- Reject duplicate declarations, duplicate widget methods and malformed documentation when opening an API snapshot. A corrected archive can be loaded on the same connection.
- Refuse an API-only rebuild when it would retain a missing or invalid resource archive. A full rebuild can repair the catalog.
- Honor alternate FrameXML TOC directive syntax, a leading UTF-8 BOM, and mixed-case Lua and XML file extensions. Report unavailable inputs as partial when partial coverage is allowed.

### Upgrade

Download the package, matching lockfile and `SHA256SUMS.txt` from this GitHub release. Follow the [installation and checksum instructions](docs/PUBLISHING.md), then start a fresh MCP connection.

## 0.9.2 — 2026-12-08

### Catalog updates

- Match Retail `12.1.7.71319` and Forever `1.60.1.71309` exactly, with updated API and FrameXML snapshots and reviewed coordinate evidence for both builds.

### Fixed

- Keep API declarations available when the resource index in a combined archive is damaged. After replacing the archive, retry the resource query on the same connection.
- Preserve the original manifest write error when closing or removing the temporary file also fails.
- Reject unknown `data:summary` options and extra manifest paths instead of silently reporting on a different catalog.

### Improved

- `get_widget_methods` names uncataloged parent widgets when the inherited method list is partial.
- CLI help, version output and argument validation run without starting the MCP server.

### Upgrade

Download the package, matching lockfile and `SHA256SUMS.txt` from this GitHub release. Follow the [installation and checksum instructions](docs/PUBLISHING.md), then start a fresh MCP connection to load the updated catalog.

## 0.9.1 — 2026-12-05

This update improves catalog recovery and reduces work during FrameXML searches.

### Fixed

- Reject malformed API entries before caching a snapshot. After replacing a damaged archive, retry the query on the same connection.
- Preserve earlier source references when a more complete declaration of the same type is selected during a catalog build.
- Report the original archive build failure alongside any error removing its temporary file.

### Improved

- Sort only the FrameXML search groups needed for the requested page. Result order and pagination stay consistent with 0.9.0.

### Upgrade

Follow the [installation and checksum instructions](docs/PUBLISHING.md), then start a fresh MCP connection.

## 0.9.0 — 2026-12-03

This release makes it easier to verify the exact WoW client build and catalog behind an MCP response, and to trace restriction and widget results back to Blizzard sources.

### Added

- Catalog replies and errors identify the server version, process instance and loaded manifests. MCP clients can compare full manifest hashes in `_meta["wow-addon-api/catalog"]` when sessions report different results.
- `search_restrictions` includes events. Use `kind: "function"` for functions and methods or `kind: "event"` for events. Exact restricted API names appear before related matches.
- `get_widget_methods` can show an intrinsic widget’s XML mixin and link its Lua method definitions when direct methods are missing from the catalog. The response identifies source coverage separately from documented signatures.

### Catalog updates

- The Retail 12.1.7 snapshot now targets `12.1.7.71263`, including reviewed FrameXML coordinate evidence for `GetLeft`, `GetTop` and `SetPoint`. Forever continues to target `1.60.1.71139`.
- Exact-build errors explain when a build is missing and direct callers to the dedicated curated tools when relevant.

### Fixed

- Interpret restriction flags according to their meaning, including restrictions expressed by false-valued flags.
- Rebuild identical catalog archives regardless of local Git branch names or filesystem traversal order. Preserve the original build error if lock cleanup also fails.

### Upgrade

Download the package, matching lockfile and `SHA256SUMS.txt` from the same GitHub release. Follow the [installation and checksum instructions](docs/PUBLISHING.md), then reconnect the MCP server to load the new catalog.

## Earlier releases

See the [GitHub release archive](https://github.com/Antrakt92/WoW-Addon-MCP/releases) for previous versions and their changelogs.
