// Testing Switchyard machines: model paths for model-based tests, transition coverage,
// matchers for vitest/jest and QUnit, and a manual clock.
import { isString } from '@sindresorhus/is'
import { manualClock, type Machine, type Clock, type State } from '@switchyard-ts/core'
import { states, toGraph, type GraphTransition, type MachineClass } from '@switchyard-ts/graph'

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

function setup<M extends Machine<unknown>>(create: () => M, options: PathOptions<M>) {
  const events: ModelEvent[] = (
    options.events ?? [
      ...new Set(
        toGraph(create().constructor as MachineClass)
          .transitions.map(t => t.event)
          .filter(e => !internalEvent.test(e)),
      ),
    ]
  ).map(e => (isString(e) ? { type: e } : e))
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

/** True when `state` is on. The root, with the path `''`, is always on. */
const active = (leaves: string[], state: string) =>
  !state || leaves.some(l => l === state || l.startsWith(`${state}.`))

/** Which of a machine class's states, transitions and guard branches the tracked machines reached. */
export function coverage(Class: MachineClass) {
  const graph = toGraph(Class)
  const allStates = states(graph)
    .slice(1)
    .filter(s => s.type !== 'history')
    .map(s => s.id)
  const label = (t: (typeof graph.transitions)[number]) =>
    `${t.source || '(root)'} -> ${t.target ?? t.source}: ${t.label}`
  const byKey = new Map<string, string[]>()
  for (const t of graph.transitions) {
    const k = `${t.source}|${t.target ?? t.source}|${t.event}`
    byKey.set(k, [...(byKey.get(k) ?? []), label(t)])
  }
  const guarded = graph.transitions.filter(t => t.guard)
  const sameEdge = (t: { source: string; target: string }, g: GraphTransition) =>
    t.source === g.source && t.target === (g.target ?? g.source)
  const patterns = [...new Set(graph.transitions.map(t => t.event))]
  /** The event of the graph that a transition took: the event, its pattern, or `always`. */
  const eventTaken = (t: { source: string; target: string }, event: string) =>
    // An eventless step reports the event that led to it.
    [event, ...patterns.filter(p => handles(p, event)), 'always'].find(e =>
      byKey.has(`${t.source}|${t.target}|${e}`),
    )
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
      const seenStates = new Set<string>()
      const seenTransitions = new Set<string>()
      const seenGuards = new Set<string>()
      for (const trace of traces) {
        for (const leaves of trace.states) {
          for (const leaf of leaves) {
            const parts = leaf.split('.')
            parts.forEach((_, i) => seenStates.add(parts.slice(0, i + 1).join('.')))
          }
          // The machine rests in the source of an eventless transition: its guard stopped it.
          for (const g of guarded)
            if (g.event === 'always' && active(leaves, g.source))
              seenGuards.add(`${label(g)} (blocked)`)
        }
        for (const e of trace.events) {
          for (const t of e.taken) {
            const event = eventTaken(t, e.event)
            for (const l of byKey.get(`${t.source}|${t.target}|${event}`) ?? [])
              seenTransitions.add(l)
          }
          for (const g of guarded) {
            const took = e.taken.some(t => sameEdge(t, g) && eventTaken(t, e.event) === g.event)
            if (took) seenGuards.add(`${label(g)} (allowed)`)
            else if (handles(g.event, e.event) && active(e.from, g.source))
              seenGuards.add(`${label(g)} (blocked)`)
          }
        }
      }
      const transitions = [...byKey.values()].flat()
      const branches = guarded.flatMap(g => [`${label(g)} (allowed)`, `${label(g)} (blocked)`])
      const report = {
        states: {
          covered: allStates.filter(s => seenStates.has(s)).length,
          total: allStates.length,
          missing: allStates.filter(s => !seenStates.has(s)),
        },
        transitions: {
          covered: transitions.filter(t => seenTransitions.has(t)).length,
          total: transitions.length,
          missing: graph.transitions.map(label).filter(t => !seenTransitions.has(t)),
        },
        guards: {
          covered: branches.filter(b => seenGuards.has(b)).length,
          total: branches.length,
          missing: branches.filter(b => !seenGuards.has(b)),
        },
      }
      return {
        ...report,
        toString: () =>
          `states ${report.states.covered}/${report.states.total}, transitions ${report.transitions.covered}/${report.transitions.total}, guards ${report.guards.covered}/${report.guards.total}` +
          [
            ...report.states.missing.map(s => `\n  state not reached: ${s}`),
            ...report.transitions.missing.map(t => `\n  transition not taken: ${t}`),
            ...report.guards.missing.map(g => `\n  guard branch not run: ${g}`),
          ].join(''),
      }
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
