# @switchyard-ts/harnessed

## 0.9.1

### Patch Changes

- 63a2334: `modelTests` shows the value when a check or `matchScreen` throws something that is not an `Error`. Before, the message ended in `undefined`, or a `TypeError` replaced it.
- Updated dependencies [100b336]
- Updated dependencies [8a1797a]
  - @switchyard-ts/core@0.9.1
  - @switchyard-ts/test@0.9.1

## 0.9.0

### Minor Changes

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

## 0.8.1

### Patch Changes

- bd62832: The homepage and the docs links are now on https://ember-workbench.dev/.
- Updated dependencies [bd62832]
  - @switchyard-ts/core@0.8.1
  - @switchyard-ts/test@0.8.1

## 0.8.0

### Patch Changes

- @switchyard-ts/core@0.8.0
  - @switchyard-ts/test@0.8.0

## 0.7.0

### Patch Changes

- @switchyard-ts/core@0.7.0
  - @switchyard-ts/test@0.7.0

## 0.6.0

### Patch Changes

- @switchyard-ts/core@0.6.0
  - @switchyard-ts/test@0.6.0

## 0.5.0

### Patch Changes

- @switchyard-ts/core@0.5.0
  - @switchyard-ts/test@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [ca2ba5e]
  - @switchyard-ts/core@0.4.0
  - @switchyard-ts/test@0.4.0

## 0.3.0

### Patch Changes

- 8df225f: Doc comments on every export that lacked one, which now show in editors and in the API reference at https://joegaudet.com/switchyard/api/.
- Updated dependencies [8df225f]
- Updated dependencies [8c4f52d]
  - @switchyard-ts/test@0.3.0
  - @switchyard-ts/core@0.3.0

## 0.2.0

### Patch Changes

- @switchyard-ts/core@0.2.0
  - @switchyard-ts/test@0.2.0

## 0.1.0

### Minor Changes

- cbc576f: Testing: `@switchyard-ts/test` finds shortest and simple model paths, reports state and
  transition coverage, and ships `toBeIn` (vitest/jest), `assert.machineIn` (QUnit) and
  `useManualClock`. `@switchyard-ts/harnessed` turns model paths into tests that drive the real UI
  through a harnessed harness.

### Patch Changes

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
- Updated dependencies [cbc576f]
- Updated dependencies [3f99e65]
  - @switchyard-ts/core@0.1.0
  - @switchyard-ts/test@0.1.0
