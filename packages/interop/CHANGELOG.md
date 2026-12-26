# @switchyard-ts/interop

## 0.9.1

### Patch Changes

- dbcd72f: Fixes in the converters:

  - `toXState`, `fromXState` and `toScxml` again convert configs with about 1,750 to 2,300 nested levels.
  - `fromXState` keeps a named delay. Before, its key became `NaN`.
  - `toScxml` writes the default of a history state at the root, and refuses a state key with a space.
  - `toClassSource` writes source that compiles in more cases: states with one PascalCase name, an action or an actor of two states, a name of an event or of a `Machine` member, a named delay (it gets a getter), a config with no id, a transition on a region or between two regions.
  - `toClassSource` lists each part that it cannot convert: transitions into a nested parallel state, and the guard and actions of `onDone` and `onError`. It names the actions of `always` and `after` transitions in a comment.

- Updated dependencies [100b336]
  - @switchyard-ts/core@0.9.1

## 0.9.0

### Patch Changes

- @switchyard-ts/core@0.9.0

## 0.8.1

### Patch Changes

- bd62832: The homepage and the docs links are now on https://ember-workbench.dev/.
- Updated dependencies [bd62832]
  - @switchyard-ts/core@0.8.1

## 0.8.0

### Patch Changes

- @switchyard-ts/core@0.8.0

## 0.7.0

### Patch Changes

- @switchyard-ts/core@0.7.0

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

- @switchyard-ts/core@0.6.0

## 0.5.0

### Patch Changes

- @switchyard-ts/core@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [ca2ba5e]
  - @switchyard-ts/core@0.4.0

## 0.3.0

### Minor Changes

- 8c4f52d: Guards can point at the getter they read, `guard: (m: Fetch) => m.hasRetriesLeft`, so TypeScript
  checks the name; diagrams still label it `hasRetriesLeft`. `m.can(FetchState.Loading)` asks
  whether some event would enter a state now, and `{ via: m.retry }` asks about one event. The
  Ember `can` helper takes a state too: `(can this.fetch FetchState.Loading via=this.fetch.retry)`.
  Guard names and `m.can.retry` keep working.

  `m.can()` and `m.matches()` take only the machine's states, and reject every other state.
  **Breaking:** each state enum declares `private declare readonly brand: never` (type-only;
  TypeScript compares classes by shape, and a private member makes each enum its own type), and an
  enum with `children` or `regions` names them, `class FetchState extends State<Attempt>`.
  `State.of` checks that `children` is that enum. The new `switchyard/state-brand` lint rule
  (in `recommended`) reports a missing brand and adds it.

### Patch Changes

- 8df225f: Doc comments on every export that lacked one, which now show in editors and in the API reference at https://joegaudet.com/switchyard/api/.
- Updated dependencies [8c4f52d]
  - @switchyard-ts/core@0.3.0

## 0.2.0

### Patch Changes

- @switchyard-ts/core@0.2.0

## 0.1.0

### Minor Changes

- 3e3b711: `@transition({ event })` names an event apart from its method (`event: 'stop'`, `'media.ended'`);
  decorated methods may no longer shadow Machine's own members. In a parallel machine, a
  transition with no `from` stays in its target's region instead of resetting every region.
  Diagrams draw transitions handled in every state from an "any state" marker. Codegen uses
  `event` for reserved and non-identifier event names.
- b64b1b1: Interop: `toXState()` exports xstate v5 JSON, `fromXState()` imports an xstate config as a
  runnable config, `toClassSource()` generates a decorated class from one, and `toScxml()` /
  `fromScxml()` write and read W3C SCXML.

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
- Updated dependencies [450f2b3]
- Updated dependencies [6f190a0]
- Updated dependencies [c26a6ab]
- Updated dependencies [ae083c6]
- Updated dependencies [c600cc6]
- Updated dependencies [a5b6f24]
- Updated dependencies [3f99e65]
  - @switchyard-ts/core@0.1.0
