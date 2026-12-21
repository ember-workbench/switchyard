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

A release is cut by pushing a tag. Nothing publishes on merge.

1. PRs that change a published package carry a changeset (`pnpm changeset`). While any are
   pending on `main`, CI keeps a "chore: version packages" PR open with the next version and
   the changelogs.
2. Merge that PR.
3. Tag the merge commit with the new version and push the tag:

   ```bash
   git switch main && git pull
   git tag -a v1.2.3 -m v1.2.3
   git push origin v1.2.3
   ```

`release.yml` checks that the tag is on `main` and matches every public package's version,
publishes whatever is not already on npm through `scripts/release-kit/publish.mjs` (OIDC trusted
publishing with provenance; an optional `NPM_TOKEN` secret publishes a package that has no trust setting yet), then creates the GitHub release. If a run
fails, re-run it: it skips what is already published.

`release.yml` and `scripts/release-kit/` come from the Ember Workbench release kit. Do not edit
them. Change `release-kit.json`, then run `node scripts/release-kit/release-kit.mjs`. The test
`scripts/release-kit.test.mjs` fails when they are not current. `scripts/release-kit/README.md`
has the details.

**A new package** cannot publish through OIDC until its name is on npm: npm sets a trusted
publisher only for a name that exists. Before the version PR that adds the package merges, claim
the name from your laptop with `node scripts/release-kit/claim.mjs <name> --yes`. It publishes a
deprecated 0.0.0 stub with 2FA, and sets `ember-workbench/switchyard` / `release.yml` as the trusted
publisher. The tag release then publishes the first real version through OIDC.

The version PR is opened by a GitHub App, not `GITHUB_TOKEN`: GitHub runs no workflows for
pushes made with `GITHUB_TOKEN`, so the PR would never get its required checks. One App serves
every repository that uses this workflow. To set it up:

1. Create a GitHub App (Settings → Developer settings → GitHub Apps → New) with webhooks off and
   repository permissions **Contents: read and write** and **Pull requests: read and write**.
2. Install it on this repository.
3. Generate a private key, then in this repository (Settings → Secrets and variables → Actions)
   add the variable `RELEASE_APP_CLIENT_ID` (the App's client ID) and the secret
   `RELEASE_APP_PRIVATE_KEY` (the whole `.pem` file).

Until the App is configured, `release.yml`'s version job is skipped rather than failing.

**First release checklist** (needs the maintainer):

1. Create the `@switchyard-ts` npm org (`@switchyard` belongs to someone else).
2. Create the release App, install it, and add `RELEASE_APP_CLIENT_ID` / `RELEASE_APP_PRIVATE_KEY`.
3. Claim each new name with `node scripts/release-kit/claim.mjs <name> --yes`. The script sets
   `ember-workbench/switchyard` / `release.yml` as the trusted publisher.
4. Merge the version PR, then push the tag.
