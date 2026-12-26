# @switchyard-ts/cli

## 0.9.1

### Patch Changes

- 533fc07: Fixes in the CLI and the page of a design:

  - The Vite plugin and `render` refuse a format that they do not know. Before, `?switchyard=png` gave a module with the text `undefined`.
  - The page logs an event that sends other events, with what each one did. Before, the page stopped with a `TypeError`.
  - The check of a tour names the machine when it has no regions.
  - The filter of a livery logo removes more forms of script.

- 3dd56ad: `add` finds the package manager of a monorepo: it looks for the lockfile, or for `packageManager`
  in `package.json`, from the folder of your app up to the root of your Git repo. Before, it ran
  `npm install` in an app of a pnpm, yarn or bun monorepo.

  It also stops when the folder of `--cwd` does not exist, and when `--path` is empty and the record
  has another path. It names the JSON file that is not valid, and it accepts a folder such as `..foo`.

- Updated dependencies [100b336]
- Updated dependencies [7dbbf8e]
- Updated dependencies [dbcd72f]
- Updated dependencies [8a1797a]
  - @switchyard-ts/core@0.9.1
  - @switchyard-ts/graph@0.9.1
  - @switchyard-ts/interop@0.9.1
  - @switchyard-ts/test@0.9.1

## 0.9.0

### Minor Changes

- c31880e: `switchyard add` copies the source of a Switchyard part into your Ember app, as the `add` command
  of shadcn/ui does: `npx @switchyard-ts/cli add announcer`. `switchyard list` shows the parts:
  `announcer`, `debug`, `resource`, `ember-concurrency` and `inspector`. `add` again updates a copy
  that you did not change, and `--dry-run`, `--diff` and `--view` show the changes first.
  `switchyard --version` shows the version.
- dcd5c04: The design page is the reference for the end-to-end tests.

  - `design.ts` takes `screens`: a design screen for each leaf state, or `{ ui: false, why }`.
    `switchyard design check` fails for a leaf with no screen.
  - `switchyard design gherkin` writes a Gherkin scenario for each walkthrough. Each step checks
    the state and compares the screen with its design.
  - `switchyard design build --run <report.json>` reads a Playwright JSON report. The page marks
    each state pass, fail, reached, missing or not run, and shows the coverage.
  - `@switchyard-ts/test`: `coverage` counts guard branches. `exposeMachine` sets `data-machine`
    and `data-state` on an element and records a trace. `recordTrace` records a trace.
  - `@switchyard-ts/harnessed`: `modelTests` takes `screens` and `matchScreen`, and compares the
    screen of each state after each step.

### Patch Changes

- Updated dependencies [dcd5c04]
  - @switchyard-ts/test@0.9.0
  - @switchyard-ts/core@0.9.0
  - @switchyard-ts/graph@0.9.0
  - @switchyard-ts/interop@0.9.0

## 0.8.1

### Patch Changes

- bd62832: The homepage and the docs links are now on https://ember-workbench.dev/.
- Updated dependencies [bd62832]
  - @switchyard-ts/core@0.8.1
  - @switchyard-ts/graph@0.8.1
  - @switchyard-ts/interop@0.8.1

## 0.8.0

### Minor Changes

- 0fc48ac: The top bar of a design page has the look of the top bar of a skillsaw page: the livery mark and name at the left, and a Light or Dark theme button at the right. The "design" tag is gone; the overline of the sheet gives the kind.

### Patch Changes

- @switchyard-ts/core@0.8.0
  - @switchyard-ts/graph@0.8.0
  - @switchyard-ts/interop@0.8.0

## 0.7.0

### Minor Changes

- ebb5149: `switchyard design build` uses the skillsaw livery of the repo, when there is one: the project name, the logo, the accent colours and the fonts of `livery` in `.skillsaw/config.json`. The page still has no outside requests, so `fontsUrl` has no effect. A livery with a bad colour, a bad font list or a logo outside the repo stops the build with the key that is wrong. With no livery, the page has the Switchyard look.

### Patch Changes

- @switchyard-ts/core@0.7.0
  - @switchyard-ts/graph@0.7.0
  - @switchyard-ts/interop@0.7.0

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

### Patch Changes

- Updated dependencies [ae80ee0]
  - @switchyard-ts/interop@0.6.0
  - @switchyard-ts/core@0.6.0
  - @switchyard-ts/graph@0.6.0

## 0.5.0

### Patch Changes

- @switchyard-ts/core@0.5.0
  - @switchyard-ts/graph@0.5.0
  - @switchyard-ts/interop@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [ca2ba5e]
  - @switchyard-ts/core@0.4.0
  - @switchyard-ts/graph@0.4.0
  - @switchyard-ts/interop@0.4.0

## 0.3.0

### Patch Changes

- 8df225f: Doc comments on every export that lacked one, which now show in editors and in the API reference at https://joegaudet.com/switchyard/api/.
- Updated dependencies [8df225f]
- Updated dependencies [8c4f52d]
  - @switchyard-ts/graph@0.3.0
  - @switchyard-ts/interop@0.3.0
  - @switchyard-ts/core@0.3.0

## 0.2.0

### Patch Changes

- @switchyard-ts/core@0.2.0
  - @switchyard-ts/graph@0.2.0
  - @switchyard-ts/interop@0.2.0

## 0.1.0

### Minor Changes

- 3f99e65: Tooling: the `switchyard` CLI (diagram, export, import; payload types from source) with a Vite
  plugin at `@switchyard-ts/cli/vite`; an ESLint plugin (unreachable states, unknown guards,
  non-exhaustive state switches); `connectInspector()` for the Stately Inspector; and
  `@switchyard-ts/skills`. `interfaceToMermaid` takes method signatures. `spawn` notifies.

### Patch Changes

- c26a6ab: Fixes from the pre-release review. `toClassSource` (and `switchyard import`) writes every name
  from an xstate or SCXML file as an escaped literal, an identifier or a one-line comment, so an
  imported file can't add code to the generated class. A machine with a named `@after` delay can
  `restore()` and validate its snapshots. `can` never raises `error.execution` when a guard throws,
  and `m.can.method` answers for a method whose `event:` names it apart. The CLI rebuilds when a
  file the machine module imports changes, and the Vite plugin watches those files.
- a5b6f24: Runtime type checks use `@sindresorhus/is` instead of `typeof`, now a dependency of these
  packages. A Standard Schema whose `~standard` is on a function (as some validators' are) is
  recognised as one.
- Updated dependencies [2cd083a]
- Updated dependencies [7e258c5]
- Updated dependencies [3e3b711]
- Updated dependencies [3696d2f]
- Updated dependencies [d820e57]
- Updated dependencies [821df28]
- Updated dependencies [b64b1b1]
- Updated dependencies [450f2b3]
- Updated dependencies [6f190a0]
- Updated dependencies [c26a6ab]
- Updated dependencies [ae083c6]
- Updated dependencies [c600cc6]
- Updated dependencies [a5b6f24]
- Updated dependencies [3f99e65]
  - @switchyard-ts/core@0.1.0
  - @switchyard-ts/graph@0.1.0
  - @switchyard-ts/interop@0.1.0
