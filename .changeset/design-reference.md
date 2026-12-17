---
'@switchyard-ts/cli': minor
'@switchyard-ts/test': minor
'@switchyard-ts/harnessed': minor
---

The design page is the reference for the end-to-end tests.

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
