# Publishing setup

## Antrakt92 fork releases

The fork distributes tested releases through [GitHub Releases](https://github.com/Antrakt92/WoW-Addon-MCP/releases).
Use the package and matching lockfile from the same release. Verify both with `SHA256SUMS.txt`,
then extract the package, place the lockfile alongside `package.json`, and run
`npm ci --omit=dev --ignore-scripts` from that directory. The MCP entry point is `src/cli.mjs`.

For maintainers, run `npm run check` and package the exact tree that passed CI on
`main`. Upload the npm tarball, lockfile, and SHA-256 checksums to a GitHub release
targeting that commit.

## Upstream publishing setup

The repository workflows handle refreshes and releases after a small one-time setup.

## 1. Protect `main`

Enable branch protection and require the `CI` checks before merge. Keep `.github/workflows/publish.yml` subject to code review because npm trusts that exact workflow.

## 2. Bootstrap the npm package

The unscoped npm name is `wow-addon-api-mcp`. This package is already bootstrapped and uses trusted publishing; maintainers can skip this section. For a new package, a trusted publisher requires an existing package, so publish its first release using one of these approaches:

1. Run `npm login`, then `npm publish --access public` from a clean, tested checkout; or
2. Add a short-lived granular npm automation token as the `NPM_TOKEN` repository secret and run the **Publish npm** workflow manually.

Remove `NPM_TOKEN` after trusted publishing works.

The initial push intentionally skips automatic publication while the package name does not yet exist. It still runs the full CI suite. After a manual bootstrap, run **Publish npm** once to create a matching GitHub release if needed.

## 3. Configure npm trusted publishing

In the package settings on npmjs.com, add a GitHub Actions trusted publisher with:

- Organization or user: `Koodattu`
- Repository: `wow-addon-api-mcp`
- Workflow filename: `publish.yml`
- Allowed action: `npm publish`

All trusted-publisher fields are case-sensitive. Use `Koodattu` exactly; a connection saved as `koodattu` fails authentication even though GitHub web URLs accept either capitalization.

The upstream workflow uses a GitHub-hosted runner, Node 24 and npm 12.2.3 with
`id-token: write` for [trusted publishing](https://docs.npmjs.com/trusted-publishers/).
It requires no GitHub environment. The npm publishing job stays disabled in this fork.

## 4. Enable refresh pull requests

In GitHub Actions settings, allow workflows to create and approve pull requests. The scheduled workflow uses `GITHUB_TOKEN` to maintain one `automation/wow-api-data` pull request. It does not auto-merge.

## Release flow

1. The refresh workflow checks Gethe's `live` and `forever` branches every six hours, maintaining separate Retail and Forever catalogs.
2. A changed deterministic dataset is tested and submitted with a patch version bump.
3. A maintainer reviews and merges the pull request.
4. `publish.yml` re-tests the exact merge commit, publishes the new npm version, and creates the matching GitHub release.

A manual workflow run is safe: it skips npm publication if that exact version already exists and creates only a missing GitHub release.
