# @switchyard-ts/skills

## 0.9.1

No changes in this release.

## 0.9.0

No changes in this release.

## 0.8.1

### Patch Changes

- bd62832: The homepage and the docs links are now on https://ember-workbench.dev/.

## 0.8.0

No changes in this release.

## 0.7.0

### Patch Changes

- ebb5149: `switchyard design build` uses the skillsaw livery of the repo, when there is one: the project name, the logo, the accent colours and the fonts of `livery` in `.skillsaw/config.json`. The page still has no outside requests, so `fontsUrl` has no effect. A livery with a bad colour, a bad font list or a logo outside the repo stops the build with the key that is wrong. With no livery, the page has the Switchyard look.
- 3a4faf2: Write four sentences of the rule and the `switchyard-design` skill in ASD-STE100, so that they pass `skillsaw prose check`. The meaning does not change.

## 0.6.0

### Minor Changes

- ae80ee0: Design a machine as one interactive page.

  - `@switchyard-ts/cli`: `switchyard design new|check|build` makes a page from `machine.ts`,
    `design.ts` (`defineDesign`, from `@switchyard-ts/cli/design`) and `ui.html`. The page runs the
    machine with its rendered UI, a live chart, a live XML (SCXML) view, each target and
    walkthroughs that `check` runs.
  - `@switchyard-ts/interop`: `toDrizzle`, `toPrisma` and `toRowCodec` give a table, a model and row
    functions with one state column for each region.
  - `@switchyard-ts/skills`: `npx switchyard-skills` also installs the `switchyard-design` skill and
    the rule `.claude/rules/switchyard-state-machines.md`.

## 0.5.0

No changes in this release.

## 0.4.0

No changes in this release.

## 0.3.0

No changes in this release.

## 0.2.0

No changes in this release.

## 0.1.0

### Minor Changes

- 3f99e65: Tooling: the `switchyard` CLI (diagram, export, import; payload types from source) with a Vite
  plugin at `@switchyard-ts/cli/vite`; an ESLint plugin (unreachable states, unknown guards,
  non-exhaustive state switches); `connectInspector()` for the Stately Inspector; and
  `@switchyard-ts/skills`. `interfaceToMermaid` takes method signatures. `spawn` notifies.
