#!/usr/bin/env bash
set -eo pipefail

# The API reference uses release sources in a disposable checkout.
if [[ "${GITHUB_ACTIONS:-}" != true ]]; then
  echo "Run this build in GitHub Actions. It replaces tracked files with release sources." >&2
  exit 1
fi

pnpm build
pnpm guide:build
pnpm stories:build
tag=$(git describe --tags --abbrev=0 --match 'v*')
# `git restore` also removes each file that the tag does not have. `git checkout` kept a
# file added since the release, and that file then failed to build with the old sources.
for dir in packages/*/; do
  if git cat-file -e "$tag:${dir}src" 2>/dev/null; then
    git restore --source="$tag" --staged --worktree -- "${dir}src"
  fi
done
# "Defined in" links point at the release's lines (packages mode only reads
# gitRevision from packageOptions). CI gates the docs on main; this renders what
# shipped, so a warning doesn't block a deploy.
node -e '
  const fs = require("node:fs"), c = JSON.parse(fs.readFileSync("typedoc.json"))
  c.packageOptions.gitRevision = process.argv[1]
  c.treatWarningsAsErrors = false
  fs.writeFileSync("typedoc.json", JSON.stringify(c))
' "$tag"
pnpm build
pnpm docs:api
cp -R docs/site _site
cp -R docs/api _site/api
# The skillsaw knowledge base (the plan) as one bundle at ember-workbench.dev/switchyard/docs/:
# the viewer, each page at its old address and the Markdown map for agents.
npx -y @skillsaw/cli@0.6 publish tree --assets files --out _site/docs
