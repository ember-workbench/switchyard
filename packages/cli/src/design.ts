// The contract for a machine design. Each design's `design.ts` calls `defineDesign` from here:
// `import { defineDesign } from '@switchyard-ts/cli/design'`.
//
// A design has three files:
// - `machine.ts`: the Switchyard model. Its JSDoc is the default note for each state and the
//   default reason for each event.
// - `design.ts`: the words and the wiring that the model does not carry (this contract).
// - `ui.html`: the rendered UI. Its `data-*` attributes connect it to the machine.

/** A note on a state. The page shows it when a person clicks the state. */
export interface Note {
  title?: string
  summary?: string
  body?: string
  /** Requirement ids that the state serves, for example `FR-3`. */
  reqs?: string[]
  /** Repo paths, `path` or `path:line`. */
  paths?: string[]
}

/** An input from outside the machine: a checkbox (boolean) or a select (options). */
export interface InputSpec {
  label: string
  /** The first value. A boolean makes a checkbox. A string with `options` makes a select. */
  value: boolean | string
  /** For a select: value → label. */
  options?: Record<string, string>
  /** An event to send after the input changes. */
  sends?: string
}

/** The values of the inputs now, by name. */
export type InputValues = Record<string, boolean | string>

/** What a page script and the `args` functions can read. */
export interface Ctx<M = unknown> {
  machine: M
  input: InputValues
  /** The `[data-ui]` root of the rendered UI. */
  root: HTMLElement
  /** Free state that a design's `setup` keeps (the selected text, for example). */
  store: Record<string, unknown>
  /** Sends an event as the console does: the page logs it and draws again. */
  send(event: string, ...args: unknown[]): void
  /** Draws the page again without an event (after a change to `store` or an input). */
  render(): void
}

/** One event button in the console, and how the UI sends it. */
export interface EventSpec<M = unknown> {
  /** What makes this event occur, for a person ("A click on Save"). */
  say: string
  /** The arguments to send. A function reads the UI's store. */
  args?: unknown[] | ((ctx: Ctx<M>) => unknown[])
  /**
   * The event is a plain method, not a `@transition` method: it decides which events to send.
   * `via` names the machine events it can send, so the chart lights them on hover.
   */
  via?: string[]
  /** For a plain method: when the button is on. Transition events use `machine.can`. */
  can?: (machine: M, ctx: Ctx<M>) => boolean
  /** Calls something other than `machine[name](...args)` (an input change, for example). */
  call?: (ctx: Ctx<M>, ...args: unknown[]) => void
}

/** A step of a walkthrough. Each step with `expect` or `emits` is also a check in the build. */
export interface TourStep {
  say: string
  send?: string
  args?: unknown[]
  /** Input changes before the event, by input name. */
  input?: InputValues
  /** The active state of each region after the step: `{ save: 'saving' }`. */
  expect?: Record<string, string>
  /** Emitted events that the step must emit, in any order. */
  emits?: string[]
}

/** A walkthrough on the page, and a check in the build. */
export interface Tour {
  name: string
  /** The requirement ids that this tour proves (`FR-2`). */
  reqs?: string[]
  steps: TourStep[]
}

/** The design of one state: a ref to a design page, or no screen and the reason. */
export type Screen = string | { ui: false; why: string }

/** A machine design: the default export of `design.ts`. */
export interface Design<M = unknown> {
  /** The page title, for example "Checkout machine". */
  title: string
  /** One or two sentences for the page header. */
  summary: string
  /** Draft, In review or Approved. The default is Draft. */
  status?: 'Draft' | 'In review' | 'Approved'
  /** The person or team that owns the design. */
  owner: string
  /** Newest last. The first row is the created date, the last the updated date. */
  changelog: { date: string; author: string; change: string }[]
  /** The Machine subclass. */
  machine: abstract new (...args: never[]) => M
  /** Links in the header: the document that this machine serves, the code. */
  links?: { label: string; href: string }[]
  inputs?: Record<string, InputSpec>
  /** Makes a new machine that reads the inputs. Called on load and on "Start again". */
  create(input: InputValues): M
  /** The console's events, by group name. Every event of the machine must be in one group. */
  events: Record<string, Record<string, EventSpec<M>>>
  /**
   * What the app does for each emitted event and each named action. Every emit, entry and exit
   * action of the machine must have a line here.
   */
  actions: Record<string, string>
  /** Notes that add to (or replace parts of) the JSDoc note of a state, by note key. */
  notes?: Record<string, Note>
  /**
   * The reason for one transition, where the event's JSDoc is not sufficient. The key is
   * `event@source`, with the source as a state path (`pressEscape@menu.open`).
   */
  reasons?: Record<string, string>
  /** Values for the "State now" panel, besides the regions. */
  watch?: Record<string, (machine: M, input: InputValues) => string>
  /** Keys pressed in the rendered UI → events (`Escape: 'pressEscape'`). */
  keys?: Record<string, string>
  tours?: Tour[]
  /**
   * The design of each leaf state, by state path: a ref to a page that shows the state
   * (`'ui/checkout.html#pay=declined'`), or `{ ui: false, why }` for a state with no screen of its
   * own. When a design has screens, each leaf state needs one. A test compares the screen of the
   * app with it, and `design build --run` shows the result on the page.
   */
  screens?: Record<string, Screen>
  /** A page script for UI that bindings cannot express (a drag, a text selection). Runs once. */
  setup?: (ctx: Ctx<M>) => void
  /** Runs after each draw, to update UI that bindings cannot express. */
  draw?: (ctx: Ctx<M>) => void
}

/** Returns the design unchanged. Its purpose is the type check. */
export function defineDesign<M>(design: Design<M>): Design<M> {
  return design
}

/** The note key for a state path: `menu.fact-picker` is `menu_fact_picker`, the root is `root`. */
export const noteKey = (path: string): string => (path ? path.replace(/[.-]/g, '_') : 'root')
