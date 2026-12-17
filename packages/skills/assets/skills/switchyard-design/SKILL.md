---
name: switchyard-design
description: Design an interactive state machine (statechart) as a Switchyard model plus one self-contained HTML page that people can use before anyone builds the feature. An interview prepares the machine; the page shows the rendered UI connected to the machine, the live chart, the reason for every transition, the actions the app runs, a live XML (SCXML) view, the machine as each target (xstate JSON, Mermaid, Drizzle, Prisma, server code), and walkthroughs that the build runs as checks. Use when someone asks to design, model or prototype a state machine or statechart, to "show how this UI behaves", or when a spec needs a machine. The page can be published as a claude.ai artifact.
---

# Switchyard design

A machine design is one folder with three files. `switchyard design build` turns it into one
page, `machine.html`, that people can use to try the machine before anyone builds it. The page
has no outside requests, so it works as a file, in a docs site and as a claude.ai artifact.

When the repo has a skillsaw livery (`livery` in `.skillsaw/config.json`), the page uses its
project name, logo, accent colours and fonts. The page loads no web font, so `fontsUrl` has no
effect. With no livery, the page has the Switchyard look. Do not copy the livery into the
design files: `build` reads it each time.

| File         | What it is                                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `machine.ts` | The Switchyard model. Its JSDoc is the note of each state and the reason of each transition.                                              |
| `design.ts`  | `defineDesign({...})`: the events for the console, the actions, the inputs, the tours, and notes or reasons that the JSDoc does not give. |
| `ui.html`    | The rendered UI, connected to the machine with `data-*` bindings.                                                                         |

The page has a header (status, owner, created and updated dates, the check count, related
links) and these sections:

| Section                     | What it holds                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Try it**                  | The walkthroughs, with each expectation marked pass or fail, and the rendered UI. **State now** shows each region and the `watch` values. **Actions** shows what the app does for each emit and action; each one flashes when it runs. A hover on a control lights its transitions.                                                                                                                 |
| **Machine**                 | The event console (a dashed event does nothing now) and the views. **Chart** is live: the states on now, the last transitions, a note for each state. **XML (SCXML)** is live too: the states on now and the last transitions are marked, and the reasons are comments. The other tabs show the machine as each target: **Class**, **xstate**, **Mermaid**, **Drizzle**, **Prisma** and **Server**. |
| **Log**                     | Each event, the transitions it took and why, the changes, and the actions it ran.                                                                                                                                                                                                                                                                                                                   |
| **Screens and tests**       | One row for each leaf state: its design screen, a preview, and the result of the last test run. The coverage line counts states, transitions, guard branches and screens that match.                                                                                                                                                                                                                |
| **Transitions and reasons** | A table of every transition with its reason.                                                                                                                                                                                                                                                                                                                                                        |
| **Changelog**               | From `changelog` in `design.ts`.                                                                                                                                                                                                                                                                                                                                                                    |

`reference/bindings.md` is the contract for the three files. `reference/interview.md` is the
interview. Two full examples are in the Switchyard repo, in `docs-app/designs/`, and run in the
guide: <https://ember-workbench.dev/switchyard/guide/#/design>.

## Before you start

The commands are in `@switchyard-ts/cli`. The type check needs `typescript`.

```bash
npm i -D @switchyard-ts/cli @switchyard-ts/core @real-enums/core typescript
```

In an Ember app, which compiles legacy decorators, add `--legacy` to each command and write
regions as `@region(Save) declare save: Save`.

## Workflow

### 1. Read first

- Read the spec that the machine serves, if one exists.
- Read the code of the screen that the machine will run. Write down each status flag, boolean
  and "mode" field that the machine replaces, with its `path:line`. The rule
  `.claude/rules/switchyard-state-machines.md` says how to see such an implicit state machine.
- Read the `switchyard` skill for the model's syntax.

### 2. Interview (12 questions)

Ask the 12 questions in `reference/interview.md` with the question tool, in rounds of 4 or
fewer. Put your recommendation first, with the label "(Recommended)". Make each question
specific to what step 1 found. Do not ask again what a spec already answers.

### 3. Start the design

```bash
npx switchyard design new <folder> --title '<Name>' --class <Name>Machine --owner '<Owner>'
```

Use single quotes, so the shell does not read the words. The title and the owner can have
letters, digits, spaces and `. , : ( ) & + _ -` only; change the words in `design.ts` after.

Put the folder where the team keeps design documents, for example `docs/machines/<slug>/`.

### 4. Write the tours first

Write the walkthroughs in `design.ts` from topic 11 of the interview: each step with `expect`
and, where the step emits, `emits`. Run `check` and make sure that the tours fail. The tours
are the tests of the design.

### 5. Write the model

Write `machine.ts` until `check` passes. Give each state value and each event method one or
more JSDoc sentences: the page shows the JSDoc of a state as its note, and the JSDoc of an
event as the reason of its transitions. Use `reasons["event@source"]` only when one event does
different things from different states.

Follow these patterns:

- One region for each part that changes independently.
- One event method for each outcome, for example `saved` and `failed`. Do not use one method with
  a flag, such as `done(ok)`.
- An `@always` method needs JSDoc too: it is the reason of that transition.
- One region for each event. A stacked `@transition` that changes two regions runs the body one
  time for each region, so each emit in it runs two times. When a second region must follow,
  give it an `@always` transition with a guard that reads the first region.
- Keep state that only the screen has (an open confirm dialog) out of a machine that a server
  stores: each region becomes a column in the Drizzle and Prisma targets.
- An emit for each piece of work that the app does (`this.emit(this.saveForm)`). The app calls
  the API and sends the result as an event. Do not use `@invoke` or `@after` in a design: they
  have no SCXML form here, and `check` rejects them.

### 6. Write the words and the UI

- `design.ts`: every event in a group, a line for every action and emit, the inputs, the
  `watch` values, the status and a changelog row for each change.
- `ui.html`: the screen, with `data-send`, `data-when` and the other bindings in
  `reference/bindings.md`. Use `setup` and `draw` in `design.ts` only for what bindings cannot
  say. `ui.html` cannot contain a script.
- Use short, plain sentences, and use the real words of the product in the UI.

### 7. Map each state to a screen

The design page is the reference for the end-to-end tests. Give each leaf state a screen in
`screens` in `design.ts`:

```ts
screens: {
  'payment.unpaid': 'screens/order.html#payment=unpaid',
  'payment.declined': 'screens/order.html#payment=declined',
  'fulfilment.syncing': { ui: false, why: 'The server holds this state. The screen does not change.' },
},
```

- A screen is a standalone HTML page next to `design.ts`. Give its root `data-design-root`, and
  give each part that a test compares `data-region="<name>"`. Give a part that changes each run,
  such as a date, `data-mask`.
- The hash picks the state. One page can show each state.
- A state with no UI change has `{ ui: false, why }`. Write the reason.

`check` fails for a leaf with no entry, an entry that names no state, a `ui: false` with no
`why`, and a ref that is not a file.

### 8. Check, build and look

```bash
npx switchyard design check <folder>
npx switchyard design build <folder> --artifact <scratch folder>/machine-<slug>.html
```

`check` type-checks the design and fails on: an empty owner or changelog, a bad status or
changelog date, a state with no note, a transition with no reason, an emit or action with no
line, an event in no group, a binding that names an unknown event, state, input or watch value,
a script in `ui.html`, a failed tour step, no tour that checks anything, an SCXML form that does
not read back to the same states and transitions, and a delayed transition or an invoke.

Open `<folder>/machine.html` in a browser. Run each walkthrough, use the rendered UI one time,
open the XML tab and each target tab, and look at the two themes.

### 9. Test against the design

Turn the tours into Gherkin scenarios for the end-to-end tests:

```bash
npx switchyard design gherkin <folder> --subject 'order card' --out e2e/features/order.feature
```

Each step checks the state, `the "order card" is in the state "..."`, and the screen,
`the "order card" matches the design "..."`. The steps come from `@harnessed-ts/playwright/design`.

In the app, call `exposeMachine(machine, { name: 'payment', element })` from
`@switchyard-ts/test`. It sets `data-machine` and `data-state` on the element, and it records a
trace for the coverage. Run Playwright with the `json` reporter, then build with the report:

```bash
npx switchyard design build <folder> --run test-results/report.json
```

The **Screens and tests** section then shows each state as pass, fail, reached, missing or not
run. The chart marks each state the same way. A state that the tests did not reach, or a guard
branch that no test took, is a gap: write a scenario for it.

### 10. Publish

The page contains `machine.ts` word for word, and all the code that `machine.ts` and `design.ts`
import. Before you publish, make sure that these files import no app code with a secret, and
that the notes name no private path.

Publish the `--artifact` copy as a claude.ai artifact when the user wants a link to share. Put
the URL in `design.ts` `links`, build again, and publish again to the same artifact. For each
later change: add a changelog row, build again and publish again.

Commit the three source files. `machine.html` is built output: commit it only when a reader
must have it offline.

## The targets

Each target tab is generated from the model by `@switchyard-ts/interop`:

| Tab         | Function         | What it is                                                                                                                                             |
| ----------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| XML (SCXML) | the design build | W3C SCXML. The state ids are the chart's paths. `fromScxml` reads it back to the same machine; `check` proves this.                                    |
| xstate      | `toXState`       | xstate v5 JSON, for Stately Studio.                                                                                                                    |
| Mermaid     | `toMermaid`      | A state diagram for a README or a pull request.                                                                                                        |
| Drizzle     | `toDrizzle`      | A table with one state column for each region.                                                                                                         |
| Prisma      | `toPrisma`       | A model with one state column for each region.                                                                                                         |
| Server      | `toRowCodec`     | `toRow` and `fromRow`: the server restores the real machine from a row (`fromRow(new OrderMachine(), row)`), sends the event, and writes the row back. |

A machine with a history state or a nested parallel state has no row form. Its Drizzle, Prisma
and Server tabs say so. Do not call `this.start()` in the constructor of a machine that a server
restores: a machine starts at its first event, and `fromRow` needs a machine that did not start.
