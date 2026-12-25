// Testing Switchyard machines: model paths for model-based tests, transition coverage,
// matchers for vitest/jest and QUnit, and a manual clock.
import { isString } from '@sindresorhus/is'
import { manualClock, type Machine, type Clock, type State } from '@switchyard-ts/core'
import {
  states,
  toGraph,
  type Graph,
  type GraphTransition,
  type MachineClass,
} from '@switchyard-ts/graph'

export { manualClock }

/** An event for the path search to try, with the arguments to send it with. */
export interface ModelEvent {
  type: string
  args?: unknown[]
}

/** One event on a {@link ModelPath}, and where it left the machine. */
export interface PathStep {
  event: string
  args: unknown[]
  /** Active leaf states after the event. */
  state: string[]
}

/** A sequence of events from a fresh machine, and the state it ends in. */
export interface ModelPath {
  /** Active leaf states at the end of the path. */
  state: string[]
  steps: PathStep[]
}

/** Options for {@link shortestPaths} and {@link simplePaths}. */
export interface PathOptions<M extends Machine<unknown>> {
  /** Events to try, with arguments. Defaults to every event method of the machine's class. */
  events?: (string | ModelEvent)[]
  /** What makes two states the same. Defaults to the active configuration. */
  key?: (machine: M) => string
  /** The longest path explored. */
  maxDepth?: number
}

const internalEvent = /^(always|after |done: |error: )/

/** The event methods of a machine class. */
const eventsOf = (Class: MachineClass) => [
  ...new Set(
    toGraph(Class)
      .transitions.map(t => t.event)
      .filter(e => !internalEvent.test(e)),
  ),
]

function setup<M extends Machine<unknown>>(create: () => M, options: PathOptions<M>) {
  const events = (options.events ?? eventsOf(create().constructor as MachineClass)).map(
    (e): ModelEvent => (isString(e) ? { type: e } : e),
  )
  const key = options.key ?? (m => m.snapshot().configuration.join(' '))
  // Replaying from a fresh machine keeps guards that read context honest.
  const replay = (steps: PathStep[]) => {
    const m = create()
    for (const s of steps) m.send(s.event, ...s.args)
    return m
  }
  const next = (steps: PathStep[], m: M) =>
    events
      .filter(e => m.can[e.type])
      .map(e => {
        const after = replay([...steps, { event: e.type, args: e.args ?? [], state: [] }])
        const step: PathStep = {
          event: e.type,
          args: e.args ?? [],
          state: after.snapshot().configuration,
        }
        return { steps: [...steps, step], machine: after }
      })
  return { key, replay, next, maxDepth: options.maxDepth ?? 25 }
}

const toPath = (steps: PathStep[], state: string[]): ModelPath => ({ state, steps })

/** One shortest event path to every reachable state, breadth first. */
export function shortestPaths<M extends Machine<unknown>>(
  create: () => M,
  options: PathOptions<M> = {},
): ModelPath[] {
  const { key, replay, next, maxDepth } = setup(create, options)
  const start = replay([])
  const seen = new Map([[key(start), toPath([], start.snapshot().configuration)]])
  let frontier = [{ steps: [] as PathStep[], machine: start }]
  for (let depth = 0; frontier.length && depth < maxDepth; depth++) {
    const following: typeof frontier = []
    for (const { steps, machine } of frontier) {
      for (const n of next(steps, machine)) {
        const k = key(n.machine)
        if (seen.has(k)) continue
        seen.set(k, toPath(n.steps, n.machine.snapshot().configuration))
        following.push(n)
      }
    }
    frontier = following
  }
  return [...seen.values()]
}

/** Every path from the start that never revisits a state, depth first. */
export function simplePaths<M extends Machine<unknown>>(
  create: () => M,
  options: PathOptions<M> & { limit?: number } = {},
): ModelPath[] {
  const { key, replay, next, maxDepth } = setup(create, options)
  const limit = options.limit ?? 1000
  const out: ModelPath[] = []
  const visit = (steps: PathStep[], machine: M, onPath: Set<string>) => {
    if (out.length >= limit || steps.length >= maxDepth) return
    for (const n of next(steps, machine)) {
      if (out.length >= limit) return
      const k = key(n.machine)
      if (onPath.has(k)) continue
      out.push(toPath(n.steps, n.machine.snapshot().configuration))
      visit(n.steps, n.machine, new Set(onPath).add(k))
    }
  }
  const start = replay([])
  visit([], start, new Set([key(start)]))
  return out
}

/** The states, transitions and guard branches reached so far, and the ones that were not. */
export interface CoverageReport {
  states: { covered: number; total: number; missing: string[] }
  transitions: { covered: number; total: number; missing: string[] }
  /**
   * Two branches for each guarded transition: `(allowed)`, when the event took it, and
   * `(blocked)`, when the event came in its source state and the guard stopped it.
   */
  guards: { covered: number; total: number; missing: string[] }
  /** The counts, then one line per state not reached, transition not taken and guard branch not run. */
  toString(): string
}

// The graph names events as diagrams do; a microstep names them as the runtime does.
function graphEvent(type: string): string {
  const after = /^xstate\.after\.([^.]+)\./.exec(type)
  if (after) return /^\d+$/.test(after[1]!) ? `after ${after[1]}ms` : `after ${after[1]}`
  const done = /^xstate\.done\.actor\.(.+)$/.exec(type)
  if (done) return `done: ${done[1]}`
  const error = /^xstate\.error\.actor\.(.+)$/.exec(type)
  if (error) return `error: ${error[1]}`
  return type
}

/**
 * What one machine did, as plain JSON: a browser test writes it, and {@link coverage} reads it.
 * `states` are the active leaf paths after each change. Each event has the leaves that were
 * active when it came, and the transitions that it took.
 */
export interface MachineTrace {
  /** The machine class name. */
  machine: string
  /** The name that the app gave it, from {@link exposeMachine}. */
  name?: string
  states: string[][]
  events: { event: string; from: string[]; taken: { source: string; target: string }[] }[]
}

/** Records what `machine` does from now on into a {@link MachineTrace}. `stop` ends the record. */
export function recordTrace(
  machine: Machine<unknown>,
  name?: string,
): {
  /** The record. It grows while the machine runs. */
  trace: MachineTrace
  /** Ends the record. */
  stop: () => void
} {
  const trace: MachineTrace = {
    machine: machine.constructor.name,
    ...(name === undefined ? {} : { name }),
    states: [],
    events: [],
  }
  let current = machine.snapshot().configuration
  trace.states.push(current)
  const offInspect = machine.inspect(e => {
    if (e.type === '@xstate.event') {
      trace.events.push({ event: graphEvent(e.event.type), from: current, taken: [] })
    } else if (e.type === '@xstate.microstep') {
      const event = graphEvent(e.event.type)
      let last = trace.events.at(-1)
      // A delayed or eventless step has no `@xstate.event` of its own.
      if (!last || last.event !== event) {
        last = { event, from: current, taken: [] }
        trace.events.push(last)
      }
      for (const t of e.transitions)
        last.taken.push({ source: t.source, target: t.targets[0] ?? t.source })
    }
  })
  const offSubscribe = machine.subscribe(() => {
    current = machine.snapshot().configuration
    trace.states.push(current)
  })
  return {
    trace,
    stop() {
      offInspect()
      offSubscribe()
    },
  }
}

/** The key on `globalThis` where {@link exposeMachine} keeps the traces of a page. */
export const TRACES = '__switchyardTraces'

/** Options for {@link exposeMachine}. */
export interface ExposeOptions {
  /** The name of the machine on the page: `data-machine`. */
  name: string
  /** The element that gets `data-machine` and `data-state`, usually the root of its UI. */
  element?: {
    /** Sets one attribute, as `Element.setAttribute` does. */
    setAttribute(name: string, value: string): void
  }
}

/**
 * For test builds: puts `data-machine` and `data-state` (the active leaf paths, with spaces
 * between them) on `element`, and keeps a {@link MachineTrace} in `globalThis.__switchyardTraces`.
 * A browser test reads the state from the attributes and the traces for {@link coverage}.
 * Returns a function that stops both.
 */
export function exposeMachine(machine: Machine<unknown>, options: ExposeOptions): () => void {
  const { trace, stop } = recordTrace(machine, options.name)
  const store = globalThis as unknown as Record<string, MachineTrace[]>
  ;(store[TRACES] ??= []).push(trace)
  const paint = () => {
    options.element?.setAttribute('data-machine', options.name)
    options.element?.setAttribute('data-state', machine.snapshot().configuration.join(' '))
  }
  paint()
  const off = machine.subscribe(paint)
  return () => {
    off()
    stop()
  }
}

/** True when a transition with `pattern` takes `event`: the name, `media.*` or `*`. */
const handles = (pattern: string, event: string) =>
  pattern === event ||
  pattern === '*' ||
  (pattern.endsWith('.*') && `${event}.`.startsWith(pattern.slice(0, -1)))

/** True when `path` is `state` or is in it. The root has the path `''`. */
const inside = (path: string, state: string) =>
  !state || path === state || path.startsWith(`${state}.`)

/** True when `state` is on. The root is always on. */
const active = (leaves: string[], state: string) => !state || leaves.some(l => inside(l, state))

type Edge = { source: string; target: string }
type TracedEvent = MachineTrace['events'][number]

const edgeKey = (t: Edge, event: string) => `${t.source}|${t.target}|${event}`
const edgeOf = (t: GraphTransition): Edge => ({ source: t.source, target: t.target ?? t.source })
const label = (t: GraphTransition) =>
  `${t.source || '(root)'} -> ${t.target ?? t.source}: ${t.label}`

/** What the traces are compared with: the parts of the graph, and how to find them. */
interface Target {
  states: string[]
  transitions: GraphTransition[]
  guarded: GraphTransition[]
  /** Source, target and event → the labels of the transitions that have them. */
  byKey: Map<string, string[]>
  /** The event of the graph that a transition took: the event, its pattern, or `always`. */
  eventTaken(t: Edge, event: string): string | undefined
}

function targetOf(graph: Graph): Target {
  const { transitions } = graph
  const byKey = new Map<string, string[]>()
  for (const t of transitions) {
    const k = edgeKey(edgeOf(t), t.event)
    byKey.set(k, [...(byKey.get(k) ?? []), label(t)])
  }
  const patterns = [...new Set(transitions.map(t => t.event))]
  return {
    states: states(graph)
      .slice(1)
      .filter(s => s.type !== 'history')
      .map(s => s.id),
    transitions,
    guarded: transitions.filter(t => t.guard),
    byKey,
    eventTaken: (t, event) =>
      // An eventless step reports the event that led to it.
      [event, ...patterns.filter(p => handles(p, event)), 'always'].find(e =>
        byKey.has(edgeKey(t, e)),
      ),
  }
}

/** The states, the transitions and the guard branches that the traces reached, by label. */
interface Reached {
  states: Set<string>
  transitions: Set<string>
  guards: Set<string>
}

function reachStates(target: Target, reached: Reached, leaves: string[]) {
  for (const leaf of leaves) {
    const parts = leaf.split('.')
    parts.forEach((_, i) => reached.states.add(parts.slice(0, i + 1).join('.')))
  }
  // The machine rests in the source of an eventless transition: its guard stopped it.
  for (const g of target.guarded)
    if (g.event === 'always' && active(leaves, g.source))
      reached.guards.add(`${label(g)} (blocked)`)
}

/** True when a transition that the machine tries before `g` took the event for `leaf`. */
function preempted(target: Target, g: GraphTransition, e: TracedEvent, leaf: string): boolean {
  const { transitions, eventTaken } = target
  return e.taken.some(t => {
    const event = eventTaken(t, e.event)
    if (event === undefined || event === 'always' || !inside(leaf, t.source)) return false
    if (t.source !== g.source) return inside(t.source, g.source)
    const key = edgeKey(t, event)
    return transitions.findIndex(x => edgeKey(edgeOf(x), x.event) === key) < transitions.indexOf(g)
  })
}

/** True when an event that `g` handles ran its guard. */
function ranGuard(target: Target, g: GraphTransition, e: TracedEvent): boolean {
  // The guard of a state that names the event counts for each event in that state.
  if (g.source && g.event === e.event) return active(e.from, g.source)
  return e.from.some(leaf => inside(leaf, g.source) && !preempted(target, g, e, leaf))
}

/** The branch of guard `g` that an event ran, or undefined when it ran none. */
function branchOf(target: Target, g: GraphTransition, e: TracedEvent): string | undefined {
  const key = edgeKey(edgeOf(g), g.event)
  if (e.taken.some(t => edgeKey(t, target.eventTaken(t, e.event) ?? '') === key)) return 'allowed'
  return handles(g.event, e.event) && ranGuard(target, g, e) ? 'blocked' : undefined
}

function reachEvent(target: Target, reached: Reached, e: TracedEvent) {
  for (const t of e.taken) {
    const event = target.eventTaken(t, e.event)
    if (event === undefined) continue
    for (const l of target.byKey.get(edgeKey(t, event))!) reached.transitions.add(l)
  }
  for (const g of target.guarded) {
    const branch = branchOf(target, g, e)
    if (branch) reached.guards.add(`${label(g)} (${branch})`)
  }
}

const count = (all: string[], reached: Set<string>) => ({
  covered: all.filter(x => reached.has(x)).length,
  total: all.length,
  missing: all.filter(x => !reached.has(x)),
})

function reportOf(target: Target, traces: MachineTrace[]): CoverageReport {
  const reached: Reached = { states: new Set(), transitions: new Set(), guards: new Set() }
  for (const trace of traces) {
    for (const leaves of trace.states) reachStates(target, reached, leaves)
    for (const e of trace.events) reachEvent(target, reached, e)
  }
  const branches = target.guarded.flatMap(g => [`${label(g)} (allowed)`, `${label(g)} (blocked)`])
  const report = {
    states: count(target.states, reached.states),
    transitions: count(target.transitions.map(label), reached.transitions),
    guards: count(branches, reached.guards),
  }
  return { ...report, toString: () => reportText(report) }
}

const reportText = ({ states, transitions, guards }: Omit<CoverageReport, 'toString'>) =>
  `states ${states.covered}/${states.total}, transitions ${transitions.covered}/${transitions.total}, guards ${guards.covered}/${guards.total}` +
  [
    ...states.missing.map(s => `\n  state not reached: ${s}`),
    ...transitions.missing.map(t => `\n  transition not taken: ${t}`),
    ...guards.missing.map(g => `\n  guard branch not run: ${g}`),
  ].join('')

/** Which of a machine class's states, transitions and guard branches the tracked machines reached. */
export function coverage(Class: MachineClass) {
  const graph = toGraph(Class)
  const target = targetOf(graph)
  const traces: MachineTrace[] = []
  const name = graph.name

  return {
    /** Records what `machine` does from now on. Returns a function that stops recording. */
    track(machine: Machine<unknown>): () => void {
      const { trace, stop } = recordTrace(machine)
      // The class name of a subclass can differ; the report reads this trace as it grows.
      traces.push(Object.assign(trace, { machine: name }))
      return stop
    },
    /** Adds a trace that a browser test read from `globalThis.__switchyardTraces`. */
    add(trace: MachineTrace): void {
      if (trace.machine === name) traces.push(trace)
    },
    /** What the tracked machines and the added traces have reached so far. */
    report(): CoverageReport {
      return reportOf(target, traces)
    },
  }
}

/** Gives `Class` (and its subclasses) a manual clock: `clock.advance(ms)` fires `@after`. */
export function useManualClock(Class: { clock?: Clock }): ReturnType<typeof manualClock> {
  const clock = manualClock()
  Class.clock = clock
  return clock
}

const where = (m: Machine<unknown>) => m.snapshot().configuration.join(', ') || '(no state)'

/**
 * The matchers' types. Merge them into your runner's matcher interface (its declaration's
 * exact type parameters, e.g. vitest's `Matchers<R, T>`), or cast: `expect(m) as SwitchyardMatchers<void>`.
 */
export interface SwitchyardMatchers<R> {
  /** Passes when `machine.matches(state)`. */
  toBeIn(state: State): R
}

/** Vitest/Jest matchers: `expect.extend(matchers)`, then `expect(m).toBeIn(State.X)`. */
export const matchers = {
  /** Passes when the machine is in `state`; the message names the states it is in. */
  toBeIn(received: Machine<unknown>, state: State) {
    const pass = received.matches(state)
    return {
      pass,
      /** Why it failed, or for `.not`, why it passed. */
      message: () =>
        `expected ${received.constructor.name} ${pass ? 'not ' : ''}to be in ${state.value}, but it is in ${where(received)}`,
    }
  },
}

interface PushResult {
  pushResult(result: { result: boolean; actual: unknown; expected: unknown; message: string }): void
}

/** Adds `assert.machineIn(machine, state, message?)` to a QUnit `assert`. Returns it. */
export function setupMachineAssertions<A extends PushResult>(
  assert: A,
): A & {
  /** Asserts the machine is in `state`; on failure QUnit shows the states it is in. */
  machineIn(machine: Machine<unknown>, state: State, message?: string): void
} {
  return Object.assign(assert, {
    machineIn(machine: Machine<unknown>, state: State, message?: string) {
      assert.pushResult({
        result: machine.matches(state),
        actual: where(machine),
        expected: state.value,
        message: message ?? `${machine.constructor.name} is in ${state.value}`,
      })
    },
  })
}
