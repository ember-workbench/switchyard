# Contributing

pnpm workspace, Node >= 22.12. Packages import each other's **built** output, so run
`pnpm build` after changing `@switchyard-ts/core` before testing a package that depends on it.

## The gate

Run all of these before pushing. CI runs the same.

```bash
pnpm install
pnpm format:check
pnpm build
pnpm lint
pnpm typecheck
pnpm test
pnpm test:ember   # QUnit in headless Chrome, through test-app/
```

## Ember

`packages/ember` is a v2 addon built with `@embroider/addon-dev`. `test-app/` compiles its
machines with Ember's own Babel (decorator-transforms), so the legacy decorator path is tested
there end to end, as well as in `packages/core/tests/dsl`.

## Decorators

The library ships dual-mode decorators: TC39 standard (`accessor` fields, `Symbol.metadata`)
and the legacy ones Ember apps compile with via decorator-transforms. Every decorator gets a
test under both. Standard decorators record on `context.metadata`; legacy ones, which have
no metadata, record in a `WeakMap` keyed by the prototype. `decorationsOf()` in
`packages/core/src/machine.ts` reads both.

## The website

`docs/site` is the landing page; `pnpm guide:build` builds the guide (`docs-app/`) into
`docs/site/guide`. The **API reference** at `/switchyard/api/` is generated: TypeDoc builds it from
the packages' TSDoc (`pnpm docs:api`, after `pnpm build`) into `docs/api/`, styled by
`docs/api.css` and `scripts/typedoc-site.mjs`, with `docs/api/llms-full.txt` beside it. The Ember
addon is documented from its emitted `declarations/`, since TypeDoc can't read `.gts`. Pages
deploys it from the latest release tag's sources, after each release. Every warning fails
`pnpm test`: an exported declaration without a doc comment, a broken `{@link}`, or an exported
signature that names a type the package doesn't export. If that type is meant to stay private,
list it in the package's `typedoc.json` `intentionallyNotExported`. `@switchyard-ts/core` is not
yet held to the doc-comment rule (its `typedoc.json` turns `notDocumented` off) until its
exports are documented.

The plan is a skillsaw page in `docs/prd/`, with the knowledge base `docs/index.html` (see "Plans
and decisions" in AGENTS.md). `pages.yml` writes them as one bundle into `docs/` of the site, with
`skillsaw publish tree`. The knowledge base is at https://ember-workbench.dev/switchyard/docs/index.html,
and an old page address opens the page in its viewer.

To preview, assembled the way Pages deploys it:

```bash
pnpm build && pnpm guide:build && pnpm docs:api
rm -rf _site && cp -R docs/site _site && cp -R docs/api _site/api
npx @skillsaw/cli@0.6 publish tree --assets files --out _site/docs
python3 -m http.server 8766 --directory _site   # http://localhost:8766/api/
```

## Releasing

The [release kit](https://github.com/ember-workbench/release-kit) manages releases through `.github/workflows/release.yml`.
Each push to `main` starts Changesets and CI in parallel.
Changesets opens a draft version PR when changesets are pending. Updates preserve its draft or ready state.

1. Add a changeset with `pnpm changeset` for each change to a published package.
2. Review the proposed versions and changelogs in the version PR.
3. Select **Ready for review** to run product tests. All draft PRs skip these tests.
4. Merge the version PR after the checks pass.

After CI passes on the merge commit, the release App verifies the version changes and creates the tag.
The tag starts automatic publication. You can ignore the generic Changesets suggestion to publish manually.
The npm job uses trusted publishing with provenance and skips published versions.
The optional `NPM_TOKEN` supports packages without trusted publishing.

For the local tools, install dependencies in an adjacent `release-kit` checkout with `npm ci`.

**A new package** cannot publish through OIDC until its name is on npm: npm sets a trusted
publisher only for a name that exists. Before the version PR that adds the package merges, claim
the name from your laptop with `node ../release-kit/tools/claim.mjs <name> --yes`. It publishes a
deprecated 0.0.0 stub with 2FA, and sets `ember-workbench/switchyard` / `release.yml` as the trusted
publisher. The tag release then publishes the first real version through OIDC.

Automatic tagging requires a version PR from the release App. Configure the App once per repository.

1. Create a GitHub App (Settings → Developer settings → GitHub Apps → New) with webhooks off and
   repository permissions **Contents: read and write** and **Pull requests: read and write**.
2. Install it on this repository.
3. Generate a private key, then in this repository (Settings → Secrets and variables → Actions)
   add the variable `RELEASE_APP_CLIENT_ID` (the App's client ID) and the secret
   `RELEASE_APP_PRIVATE_KEY` (the whole `.pem` file).

**First release checklist** (needs the maintainer):

1. Create the `@switchyard-ts` npm org (`@switchyard` belongs to someone else).
2. Create the release App, install it, and add `RELEASE_APP_CLIENT_ID` / `RELEASE_APP_PRIVATE_KEY`.
3. Claim each new name with `node ../release-kit/tools/claim.mjs <name> --yes`. The script sets
   `ember-workbench/switchyard` / `release.yml` as the trusted publisher.
4. Merge the version PR. The release App tags it after CI passes.
