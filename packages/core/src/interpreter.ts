// An SCXML interpreter over a plain-data config. The algorithm, and most function names, are
// the W3C recommendation's Appendix D (https://www.w3.org/TR/scxml/#AlgorithmforSCXMLInterpretation).
// The decorator DSL compiles to this config; nothing here knows about classes or enums.
import { isFunction, isNumber } from '@sindresorhus/is'

export interface EventObject {
  type: string
  [key: string]: unknown
}

export interface ActionApi {
  /** Queue on the internal queue: handled before any other external event. */
  raise(event: EventObject): void
  /** Queue on the external queue: handled once the current macrostep completes. */
  send(event: EventObject): void
  /** Deliver to an invoked actor by id: a child machine's `send`, or a callback actor's `receive`. */
  sendTo(id: string, event: EventObject): void
}

export type Action = (event: EventObject, api: ActionApi) => void
export type Guard = (event: EventObject) => boolean

export interface TransitionConfig {
  /** Absolute dotted paths from the root: `'loading.retrying'`. None makes it targetless. */
  target?: string | string[]
  guard?: Guard
  actions?: Action[]
  /** Exit and re-enter the source even when every target is its descendant. */
  reenter?: boolean
}

export interface StateConfig {
  type?: 'parallel' | 'final' | 'history'
  /** A compound state's initial child key. Defaults to the first non-history child. */
  initial?: string
  /** For `type: 'history'`. Defaults to shallow. */
  history?: 'shallow' | 'deep'
  /** For `type: 'history'`: entered when nothing is recorded. Defaults to the parent's initial. */
  target?: string
  states?: Record<string, StateConfig>
  /**
   * Keys are event descriptors, as in xstate v5: an exact name, `'error.*'` for `error` and
   * every `error.…` event, or `'*'` for all. (SCXML's bare-prefix matching would make
   * `done.state.p` also match `done.state.p.r1`; SCXML import translates to this form.)
   */
  on?: Record<string, TransitionConfig | TransitionConfig[]>
  always?: TransitionConfig[]
  entry?: Action[]
  exit?: Action[]
  /**
   * Delayed transitions, keyed by milliseconds or a named delay (see `delays`); cancelled if the
   * state exits first.
   */
  after?: Record<number | string, TransitionConfig | TransitionConfig[]>
  /** Actors that run while this state is active. */
  invoke?: InvokeConfig[]
}

export interface InvokeInput {
  /** Aborted when the invoking state exits. */
  signal: AbortSignal
  /** Send an event to the invoking machine. Ignored once the state has exited. */
  sendBack(event: EventObject): void
  /** Listen for events sent to this actor with `sendTo`. */
  receive(listener: (event: EventObject) => void): void
  /** The event that entered the invoking state. */
  event: EventObject
}

export interface Observer {
  next(value: unknown): void
  error(error: unknown): void
  complete(): void
}

export interface Subscribable {
  subscribe(observer: Observer): { unsubscribe(): void }
}

export interface InvokeConfig {
  /** Defaults to `<state path>:invocation[<index>]`. */
  id?: string
  /**
   * Starts the actor. What it returns decides the kind: a promise (done with its value, or an
   * error), an Interpreter (a child machine, done when it reaches a final state), a
   * Subscribable (values arrive as `xstate.snapshot.<id>`, then done), or a cleanup function
   * (a callback actor).
   */
  src(input: InvokeInput): unknown
  /** A child machine's output for its done event. */
  output?(): unknown
  /** Taken on `xstate.done.actor.<id>`; the event carries `output`. */
  onDone?: TransitionConfig
  /** Taken on `xstate.error.actor.<id>`; the event carries `error`. */
  onError?: TransitionConfig
}

export interface Clock {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

/** A machine's resting state, as JSON: the active leaves, and what each history state recorded. */
export interface Snapshot {
  status?: Status
  /** Active state paths. Ancestors, default descendants and missing regions are filled in. */
  configuration: string[]
  history?: Record<string, string[]>
}

export type InspectionEvent =
  | { type: '@xstate.event'; event: EventObject }
  | {
      type: '@xstate.microstep'
      event: EventObject
      transitions: { source: string; targets: string[] }[]
    }
  | { type: '@xstate.snapshot'; configuration: string[]; status: Status }

export type MachineConfig = StateConfig

export type Status = 'idle' | 'active' | 'done' | 'stopped'

export interface Interpreter {
  readonly status: Status
  /** Active state paths in document order. */
  readonly configuration: string[]
  matches(path: string): boolean
  /** Whether `event` would take a transition now, guards included; with `to`, one entering it. */
  can(event: EventObject, to?: string): boolean
  start(): this
  send(event: EventObject): this
  stop(): this
  /** Called after every macrostep that took a transition. Returns an unsubscribe function. */
  subscribe(listener: (interpreter: Interpreter) => void): () => void
  snapshot(): Required<Snapshot>
  /**
   * Replaces the configuration with `snapshot`'s, running no entry or exit actions. Running
   * actors and timers stop; the restored states' timers and invokes start. Starts an idle machine.
   */
  restore(snapshot: Snapshot): this
  /** Delivers an event to an invoked actor by id. False when no such actor is running. */
  sendTo(id: string, event: EventObject): boolean
  /** Streams events, microsteps and snapshots. Returns an unsubscribe function. */
  inspect(listener: (event: InspectionEvent) => void): () => void
}

type NodeType = 'atomic' | 'compound' | 'parallel' | 'final' | 'history'

interface Node {
  id: string
  type: NodeType
  parent: Node | undefined
  children: Node[]
  order: number
  entry: Action[]
  exit: Action[]
  transitions: Transition[]
  initial?: Node
  history?: 'shallow' | 'deep'
  /** A history state's default transition. */
  fallback?: Transition
  /** `after` keys: milliseconds, or the name of a delay from the interpreter's `delays`. */
  delays: string[]
  invokes: { id: string; config: InvokeConfig }[]
}

interface Transition {
  source: Node
  /** Space-separated event descriptors; undefined for an eventless transition. */
  event: string | undefined
  targets: Node[]
  guard: Guard | undefined
  actions: Action[]
  reenter: boolean
}

export interface InterpreterOptions {
  /** Called for an external event that no transition handles. */
  onUnhandled?(event: EventObject): void
  /** Timers for `after`. Defaults to the global setTimeout; tests pass `manualClock()`. */
  clock?: Clock
  /** Named `after` delays, read each time their state is entered: `after: { greenFor: … }`. */
  delays?: Record<string, () => number>
}

const realClock: Clock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
}

interface Actor {
  node: Node
  stop(): void
  send(event: EventObject): void
}

function indexNodes(root: Node): Map<string, Node> {
  const nodes = new Map<string, Node>()
  const index = (n: Node) => {
    nodes.set(n.id, n)
    n.children.forEach(index)
  }
  index(root)
  return nodes
}

function snapshotNode(nodes: Map<string, Node>, path: string): Node {
  const n = path ? nodes.get(path) : undefined
  if (!n || n.type === 'history') throw new Error(`Snapshot names unknown state "${path}"`)
  return n
}

function snapshotHistory(nodes: Map<string, Node>, snap: Snapshot) {
  return Object.entries(snap.history ?? {}).map(([id, paths]) => {
    const h = nodes.get(id)
    if (h?.type !== 'history') throw new Error(`Snapshot names unknown history state "${id}"`)
    return [h, paths.map(p => snapshotNode(nodes, p))] as const
  })
}

/** The path of the snapshot that is, or is inside, state `k`. */
const activeOwner = (snap: Snapshot, leaves: Node[]) => (k: Node) =>
  snap.configuration.find((_p, i) => leaves[i] === k || isDescendant(leaves[i]!, k))

/** A compound state with two active children is a snapshot that cannot be real. */
function assertOneChildActive(
  root: Node,
  toEnter: Set<Node>,
  from: (k: Node) => string | undefined,
) {
  for (const c of [root, ...toEnter]) {
    if (c.type !== 'compound') continue
    const kids = c.children.filter(k => toEnter.has(k))
    if (kids.length < 2) continue
    throw new Error(`Snapshot has both "${from(kids[0]!)}" and "${from(kids[1]!)}" active`)
  }
}

/** How the interpreter reaches an actor. What `src` returns decides both. */
interface ActorLink {
  stop(): void
  send(event: EventObject): void
}

interface ActorReport {
  /** A value of a Subscribable. */
  next(value: unknown): void
  done(output: unknown): void
  fail(error: unknown): void
  /** The output of a child machine. */
  output(): unknown
}

function connectChild(child: Interpreter, link: ActorLink, report: ActorReport) {
  link.send = e => void child.send(e)
  link.stop = () => void child.stop()
  const off = child.subscribe(c => {
    if (c.status !== 'done') return
    off()
    report.done(report.output())
  })
  child.start()
  if (child.status === 'done') report.done(report.output())
}

/** Follows what `src` returned: a child machine, a promise, a Subscribable or a cleanup function. */
function connect(result: unknown, link: ActorLink, report: ActorReport) {
  if (isInterpreter(result)) return connectChild(result, link, report)
  if (isThenable(result)) return void result.then(report.done, report.fail)
  if (isSubscribable(result)) {
    const sub = result.subscribe({
      next: report.next,
      error: report.fail,
      complete: () => report.done(undefined),
    })
    link.stop = () => sub.unsubscribe()
  } else if (isFunction(result)) {
    // Called with no receiver, as a cleanup function expects.
    link.stop = () => void result()
  }
}

/** What the sets of states depend on while a machine runs. */
interface Tree {
  root: Node
  configuration: ReadonlySet<Node>
  historyValue: ReadonlyMap<Node, Node[]>
  run(actions: Action[]): void
}

/** The sets of Appendix D: which transitions stay, and which states they exit and enter. */
function stateSets({ root, configuration, historyValue, run }: Tree) {
  function removeConflictingTransitions(enabled: Transition[]): Transition[] {
    let filtered: Transition[] = []
    for (const t1 of enabled) {
      let preempted = false
      const toRemove = new Set<Transition>()
      const exit1 = computeExitSet([t1])
      for (const t2 of filtered) {
        if (![...computeExitSet([t2])].some(s => exit1.has(s))) continue
        if (isDescendant(t1.source, t2.source)) toRemove.add(t2)
        else {
          preempted = true
          break
        }
      }
      if (!preempted) filtered = [...filtered.filter(t => !toRemove.has(t)), t1]
    }
    return filtered
  }

  function computeExitSet(transitions: Transition[]): Set<Node> {
    const toExit = new Set<Node>()
    for (const t of transitions) {
      if (!t.targets.length) continue
      const domain = getTransitionDomain(t)
      for (const s of configuration) if (isDescendant(s, domain)) toExit.add(s)
    }
    return toExit
  }

  /** The states of a snapshot. The entry of a history state reads `historyValue`. */
  function statesToRestore(leaves: Node[]) {
    const toEnter = new Set<Node>()
    for (const n of leaves) {
      addDescendantStatesToEnter(n, toEnter)
      addAncestorStatesToEnter(n, root, toEnter)
    }
    if (root.type === 'parallel') addMissingRegions(root, toEnter)
    return toEnter
  }

  function statesToEnter(enabled: Transition[]) {
    const toEnter = new Set<Node>()
    for (const t of enabled) {
      for (const s of t.targets) addDescendantStatesToEnter(s, toEnter)
      const domain = getTransitionDomain(t)
      for (const s of getEffectiveTargetStates(t)) addAncestorStatesToEnter(s, domain, toEnter)
      // SCXML's domain is never parallel; a parallel root re-enters any region left out.
      if (domain === root && root.type === 'parallel') addMissingRegions(root, toEnter)
    }
    return toEnter
  }

  function addDescendantStatesToEnter(state: Node, toEnter: Set<Node>) {
    if (state.type === 'history') {
      const recorded = historyValue.get(state)
      const targets = recorded ?? state.fallback!.targets
      if (!recorded) run(state.fallback!.actions)
      for (const s of targets) addDescendantStatesToEnter(s, toEnter)
      for (const s of targets) addAncestorStatesToEnter(s, state.parent!, toEnter)
      return
    }
    toEnter.add(state)
    if (state.type === 'compound') {
      addDescendantStatesToEnter(state.initial!, toEnter)
      addAncestorStatesToEnter(state.initial!, state, toEnter)
    } else if (state.type === 'parallel') addMissingRegions(state, toEnter)
  }

  function addMissingRegions(state: Node, toEnter: Set<Node>) {
    for (const child of state.children.filter(isState)) {
      if (![...toEnter].some(s => isDescendant(s, child)))
        addDescendantStatesToEnter(child, toEnter)
    }
  }

  function addAncestorStatesToEnter(state: Node, ancestor: Node, toEnter: Set<Node>) {
    for (const anc of properAncestors(state, ancestor)) {
      if (anc === root) continue
      toEnter.add(anc)
      if (anc.type === 'parallel') addMissingRegions(anc, toEnter)
    }
  }

  function getTransitionDomain(t: Transition): Node {
    const targets = getEffectiveTargetStates(t)
    if (t.source === root) return root
    if (!t.reenter && t.source.type === 'compound' && targets.every(s => isDescendant(s, t.source)))
      return t.source
    return findLCCA([t.source, ...targets])
  }

  function getEffectiveTargetStates(t: Transition): Node[] {
    const targets = new Set<Node>()
    for (const s of t.targets) {
      if (s.type !== 'history') targets.add(s)
      else
        for (const h of historyValue.get(s) ?? getEffectiveTargetStates(s.fallback!)) targets.add(h)
    }
    return [...targets]
  }

  function isInFinalState(s: Node): boolean {
    if (s.type === 'compound')
      return s.children.some(c => c.type === 'final' && configuration.has(c))
    if (s.type === 'parallel') return s.children.filter(isState).every(isInFinalState)
    return false
  }

  return {
    removeConflictingTransitions,
    computeExitSet,
    statesToRestore,
    statesToEnter,
    isInFinalState,
  }
}

export function createInterpreter(
  config: MachineConfig,
  options: InterpreterOptions = {},
): Interpreter {
  const root = build(config)
  const nodes = indexNodes(root)
  const nodeAt = (path: string) => snapshotNode(nodes, path)
  const configuration = new Set<Node>()
  const historyValue = new Map<Node, Node[]>()
  const internalQueue: EventObject[] = []
  const externalQueue: EventObject[] = []
  const listeners = new Set<(interpreter: Interpreter) => void>()
  const inspectors = new Set<(event: InspectionEvent) => void>()
  const clock = options.clock ?? realClock
  const timers = new Map<Node, unknown[]>()
  const actors = new Map<string, Actor>()
  const toInvoke = new Set<Node>()
  let status: Status = 'idle'
  let processing = false
  let event: EventObject = { type: 'xstate.init' }
  let tookTransition = false
  // A function, not an inline comparison: actions can stop the machine mid-call, which
  // TypeScript's narrowing of `status` cannot see.
  const stopped = () => status === 'stopped'

  const sets = stateSets({ root, configuration, historyValue, run })
  const api = makeApi()

  function makeApi(): ActionApi {
    return {
      raise: e => void internalQueue.push(e),
      send: e => void interpreter.send(e),
      sendTo: (id, e) => {
        const actor = actors.get(id)
        if (actor) actor.send(e)
        else internalQueue.push({ type: 'error.communication', id, event: e })
      },
    }
  }

  function inspect(e: InspectionEvent) {
    for (const listener of [...inspectors]) listener(e)
  }

  // SCXML 5.10.2: an error stops the rest of its block and raises error.execution.
  function run(actions: Action[]) {
    try {
      for (const action of actions) action(event, api)
    } catch (error) {
      internalQueue.push({ type: 'error.execution', error })
    }
  }

  // Runs one step with `processing` set; a stop made during the step exits the states after it.
  function processStep(step: () => void) {
    processing = true
    try {
      step()
    } finally {
      processing = false
      if (stopped()) exitAll()
    }
  }

  function startMachine() {
    status = 'active'
    processStep(enterInitial)
  }

  function enterInitial() {
    run(root.entry)
    const targets = root.type === 'parallel' ? root.children.filter(isState) : [root.initial!]
    enterStates([transition(root, undefined, targets)])
    runToStable()
    endMacrostep()
    if (!stopped()) notify()
    drain()
  }

  function readSnapshot(): Required<Snapshot> {
    return {
      status,
      configuration: [...configuration]
        .filter(isAtomic)
        .sort(byDocumentOrder)
        .map(n => n.id),
      history: Object.fromEntries([...historyValue].map(([h, ns]) => [h.id, ns.map(n => n.id)])),
    }
  }

  function setHistory(history: Iterable<readonly [Node, Node[]]>) {
    historyValue.clear()
    for (const [h, ns] of history) historyValue.set(h, [...ns])
  }

  function restoreSnapshot(snap: Snapshot) {
    const leaves = snap.configuration.map(nodeAt)
    const history = snapshotHistory(nodes, snap)
    const recorded = [...historyValue]
    setHistory(history)
    let toEnter: Set<Node>
    try {
      toEnter = sets.statesToRestore(leaves)
      assertOneChildActive(root, toEnter, activeOwner(snap, leaves))
    } catch (error) {
      setHistory(recorded)
      throw error
    }
    halt()
    configuration.clear()
    status = snap.status === 'done' ? 'done' : 'active'
    for (const n of [...toEnter].sort(byDocumentOrder)) {
      configuration.add(n)
      if (status === 'active') activate(n)
    }
    processStep(settleRestored)
  }

  function settleRestored() {
    endMacrostep()
    notify()
    drain()
  }

  const interpreter = makeInterpreter()

  function makeInterpreter(): Interpreter {
    return {
      get status() {
        return status
      },
      get configuration() {
        return [...configuration].sort(byDocumentOrder).map(n => n.id)
      },
      matches(path) {
        return [...configuration].some(n => n.id === path)
      },
      can(e, to) {
        return (
          status === 'active' &&
          selectTransitions(e, true).some(
            t => !to || t.targets.some(n => n.id === to || n.id.startsWith(`${to}.`)),
          )
        )
      },
      start() {
        if (status === 'idle') startMachine()
        return this
      },
      send(e) {
        if (status === 'stopped' || status === 'done') return this
        externalQueue.push(e)
        if (status === 'active' && !processing) {
          processStep(drain)
        }
        return this
      },
      // Stopping mid-step (from an action or a listener) ends the step where it stands; the
      // remaining states exit once control is back at the step boundary, as SCXML's exitInterpreter.
      stop() {
        const wasActive = status === 'active'
        status = 'stopped'
        if (wasActive && !processing) exitAll()
        else halt()
        return this
      },
      snapshot: readSnapshot,
      restore(snap) {
        restoreSnapshot(snap)
        return this
      },
      subscribe(listener) {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
      sendTo(id, e) {
        const actor = actors.get(id)
        actor?.send(e)
        return Boolean(actor)
      },
      inspect(listener) {
        inspectors.add(listener)
        return () => void inspectors.delete(listener)
      },
    }
  }

  function exitAll() {
    processing = true
    try {
      for (const s of [...configuration].sort(byExitOrder)) {
        cancel(s)
        configuration.delete(s)
        run(s.exit)
      }
      run(root.exit)
    } finally {
      processing = false
      halt()
    }
  }

  function notify() {
    inspect({ type: '@xstate.snapshot', configuration: interpreter.configuration, status })
    for (const listener of [...listeners]) listener(interpreter)
  }

  // Timers and actors belong to states; once nothing is active they all go.
  function halt() {
    for (const handles of timers.values()) for (const h of handles) clock.clearTimeout(h)
    timers.clear()
    for (const actor of [...actors.values()]) actor.stop()
    actors.clear()
    toInvoke.clear()
    externalQueue.length = internalQueue.length = 0
  }

  // SCXML: invokes start at the end of the macrostep, for entered states still active.
  function endMacrostep() {
    if (stopped()) return
    if (status === 'done') return halt()
    const states = [...toInvoke].sort(byDocumentOrder)
    toInvoke.clear()
    for (const s of states) {
      if (!configuration.has(s)) continue
      for (const inv of s.invokes) startActor(s, inv.id, inv.config)
    }
  }

  function startActor(node: Node, id: string, config: InvokeConfig) {
    const controller = new AbortController()
    const receivers: ((e: EventObject) => void)[] = []
    const link: ActorLink = { stop: () => {}, send: e => receivers.forEach(r => r(e)) }
    const actor: Actor = {
      node,
      stop: () => {
        controller.abort()
        link.stop()
      },
      send: e => link.send(e),
    }
    const live = () => !controller.signal.aborted && actors.get(id) === actor
    const sendBack = (e: EventObject) => void (live() && interpreter.send(e))
    const finish = (e: EventObject) => {
      if (!live()) return
      actors.delete(id)
      interpreter.send(e)
    }
    const fail = (error: unknown) => finish({ type: `xstate.error.actor.${id}`, error })
    // An id names one actor. The one that had it gets no more events, so it stops.
    actors.get(id)?.stop()
    actors.set(id, actor)
    let result: unknown
    try {
      result = config.src({
        signal: controller.signal,
        sendBack,
        receive: r => void receivers.push(r),
        event,
      })
    } catch (error) {
      return fail(error)
    }
    connect(result, link, {
      next: snapshot => sendBack({ type: `xstate.snapshot.${id}`, snapshot }),
      done: output => finish({ type: `xstate.done.actor.${id}`, output }),
      fail,
      output: () => config.output?.(),
    })
  }

  function delayOf(key: string): number {
    const ms = /^\d+$/.test(key) ? Number(key) : options.delays?.[key]?.()
    if (!isNumber(ms) || !(ms >= 0)) throw new Error(`after: no delay "${key}"`)
    return ms
  }

  // A state's timers start now; its invokes at the end of the macrostep.
  function activate(s: Node) {
    if (s.invokes.length) toInvoke.add(s)
    if (s.delays.length)
      timers.set(
        s,
        s.delays.map(key =>
          clock.setTimeout(() => interpreter.send({ type: afterEvent(key, s) }), delayOf(key)),
        ),
      )
  }

  function cancel(s: Node) {
    for (const h of timers.get(s) ?? []) clock.clearTimeout(h)
    timers.delete(s)
    toInvoke.delete(s)
    for (const [id, actor] of actors) {
      if (actor.node !== s) continue
      actors.delete(id)
      actor.stop()
    }
  }

  function drain() {
    while (status === 'active' && externalQueue.length) {
      event = externalQueue.shift()!
      inspect({ type: '@xstate.event', event })
      tookTransition = false
      const enabled = selectTransitions(event)
      if (enabled.length) microstep(enabled)
      else options.onUnhandled?.(event)
      runToStable()
      endMacrostep()
      if (tookTransition) notify()
    }
  }

  // The inner loop of mainEventLoop: eventless transitions, then raised events, until stable.
  function runToStable() {
    while (status === 'active') {
      let enabled = selectTransitions(undefined)
      if (!enabled.length) {
        if (!internalQueue.length) return
        event = internalQueue.shift()!
        inspect({ type: '@xstate.event', event })
        enabled = selectTransitions(event)
      }
      if (enabled.length) microstep(enabled)
    }
  }

  // SCXML 5.9: a condition that throws is false, and raises error.execution.
  // A probe (`can`) only asks: a guard that throws there is false, and raises nothing.
  function passes(t: Transition, e: EventObject, probe: boolean): boolean {
    if (!t.guard) return true
    try {
      return t.guard(e)
    } catch (error) {
      if (!probe) internalQueue.push({ type: 'error.execution', error })
      return false
    }
  }

  function selectTransitions(e: EventObject | undefined, probe = false): Transition[] {
    const enabled = new Set<Transition>()
    const atomic = [...configuration].filter(s => s.type === 'atomic' || s.type === 'final')
    for (const state of atomic.sort(byDocumentOrder)) {
      for (const s of [state, ...properAncestors(state, undefined)]) {
        const t = s.transitions.find(
          t =>
            (e ? t.event !== undefined && matchesEvent(t.event, e.type) : t.event === undefined) &&
            passes(t, e ?? event, probe),
        )
        if (t) {
          enabled.add(t)
          break
        }
      }
    }
    return sets.removeConflictingTransitions([...enabled])
  }

  function microstep(enabled: Transition[]) {
    tookTransition = true
    if (inspectors.size)
      inspect({
        type: '@xstate.microstep',
        event,
        transitions: enabled.map(t => ({ source: t.source.id, targets: t.targets.map(n => n.id) })),
      })
    exitStates(enabled)
    for (const t of enabled) if (status === 'active') run(t.actions)
    if (status === 'active') enterStates(enabled)
  }

  function exitStates(enabled: Transition[]) {
    const toExit = [...sets.computeExitSet(enabled)].sort(byExitOrder)
    for (const s of toExit) {
      for (const h of s.children.filter(c => c.type === 'history')) {
        historyValue.set(
          h,
          [...configuration].filter(c =>
            h.history === 'deep' ? isAtomic(c) && isDescendant(c, s) : c.parent === s,
          ),
        )
      }
    }
    for (const s of toExit) {
      if (stopped()) return
      cancel(s)
      run(s.exit)
      configuration.delete(s)
    }
  }

  function enterStates(enabled: Transition[]) {
    for (const s of [...sets.statesToEnter(enabled)].sort(byDocumentOrder)) {
      if (stopped()) return
      configuration.add(s)
      activate(s)
      run(s.entry)
      if (s.type === 'final') announceFinal(s)
    }
  }

  function announceFinal(s: Node) {
    const parent = s.parent!
    if (parent === root) {
      status = 'done'
      return
    }
    internalQueue.push({ type: `done.state.${parent.id}` })
    // Appendix D checks only the grandparent; a parallel nested in a parallel needs the chain.
    for (
      let anc = parent.parent;
      anc?.type === 'parallel' && sets.isInFinalState(anc);
      anc = anc.parent
    ) {
      if (anc === root) {
        status = 'done'
        break
      }
      internalQueue.push({ type: `done.state.${anc.id}` })
    }
  }

  return interpreter
}

interface BuildState {
  byId: Map<string, Node>
  pending: [Node, StateConfig][]
  order: number
}

/** The root is compound also with no states: building it then reports the missing initial state. */
const nodeTypeOf = (cfg: StateConfig, parent: Node | undefined): NodeType =>
  cfg.type ?? (!parent || Object.keys(cfg.states ?? {}).length ? 'compound' : 'atomic')

const invokesOf = (cfg: StateConfig, id: string) =>
  (cfg.invoke ?? []).map((config, i) => ({
    id: config.id ?? `${id || '(root)'}:invocation[${i}]`,
    config,
  }))

function setInitial(n: Node, cfg: StateConfig, keys: string[]) {
  const id = n.id
  const initial = cfg.initial ?? keys.find(k => cfg.states![k]!.type !== 'history')
  n.initial = n.children.find(c => c.id.split('.').pop() === initial)
  if (!n.initial) throw new Error(`State "${id || '(root)'}" has no initial state "${initial}"`)
  if (n.initial.type === 'history' && !cfg.states![initial!]!.target)
    throw new Error(`State "${id || '(root)'}": an initial history state needs a target`)
}

function assertKey(key: string | undefined) {
  if (key?.includes('.')) throw new Error(`State key "${key}" cannot contain "."`)
}

const pathOf = (key: string | undefined, parent: Node | undefined) =>
  parent?.id ? `${parent.id}.${key}` : (key ?? '')

/** The node of a state, before its children, its transitions and its place in the order. */
function bareNode(cfg: StateConfig, key: string | undefined, parent: Node | undefined): Node {
  assertKey(key)
  const id = pathOf(key, parent)
  const type = nodeTypeOf(cfg, parent)
  return {
    id,
    type,
    parent,
    children: [],
    order: 0,
    entry: cfg.entry ?? [],
    exit: cfg.exit ?? [],
    transitions: [],
    delays: Object.keys(cfg.after ?? {}),
    invokes: invokesOf(cfg, id),
    ...(type === 'history' ? { history: cfg.history ?? 'shallow' } : {}),
  }
}

function buildNode(
  b: BuildState,
  cfg: StateConfig,
  key: string | undefined,
  parent: Node | undefined,
): Node {
  const n = bareNode(cfg, key, parent)
  const keys = Object.keys(cfg.states ?? {})
  n.order = b.order++
  b.byId.set(n.id, n)
  n.children = keys.map(k => buildNode(b, cfg.states![k]!, k, n))
  if (n.type === 'compound') setInitial(n, cfg, keys)
  b.pending.push([n, cfg])
  return n
}

function resolveTargets(
  byId: Map<string, Node>,
  from: Node,
  target: string | string[] | undefined,
): Node[] {
  return [target ?? []].flat().map(path => {
    const t = byId.get(path)
    if (!t) throw new Error(`State "${from.id}" targets unknown state "${path}"`)
    return t
  })
}

type Invocation = Node['invokes'][number]
type Described = readonly [string | undefined, TransitionConfig]

const described = (
  entries: [string, TransitionConfig | TransitionConfig[]][],
  nameOf: (key: string) => string,
): Described[] => entries.flatMap(([key, ts]) => [ts].flat().map(t => [nameOf(key), t] as const))

const invokeTransitions = ({ id, config }: Invocation): Described[] => [
  ...(config.onDone ? [[`xstate.done.actor.${id}`, config.onDone] as const] : []),
  ...(config.onError ? [[`xstate.error.actor.${id}`, config.onError] as const] : []),
]

function addTransitions(byId: Map<string, Node>, n: Node, cfg: StateConfig) {
  const make = (event: string | undefined, t: TransitionConfig): Transition => ({
    source: n,
    event,
    targets: resolveTargets(byId, n, t.target),
    guard: t.guard,
    actions: t.actions ?? [],
    reenter: t.reenter ?? false,
  })
  const listed: Described[] = [
    ...described(Object.entries(cfg.on ?? {}), key => key),
    ...Array.from(cfg.always ?? [], t => [undefined, t] as const),
    ...described(Object.entries(cfg.after ?? {}), ms => afterEvent(ms, n)),
    ...n.invokes.flatMap(invokeTransitions),
  ]
  for (const [event, t] of listed) n.transitions.push(make(event, t))
}

function historyFallback(byId: Map<string, Node>, n: Node, cfg: StateConfig): Transition {
  const parent = n.parent!
  const defaults = parent.type === 'parallel' ? parent.children.filter(isState) : [parent.initial!]
  return transition(n, undefined, cfg.target ? resolveTargets(byId, n, cfg.target) : defaults)
}

function build(config: MachineConfig): Node {
  const b: BuildState = { byId: new Map<string, Node>(), pending: [], order: 0 }
  const root = buildNode(b, config, undefined, undefined)
  for (const [n, cfg] of b.pending) {
    addTransitions(b.byId, n, cfg)
    if (n.type === 'history') n.fallback = historyFallback(b.byId, n, cfg)
  }
  return root
}

const afterEvent = (delay: string, n: Node) => `xstate.after.${delay}.${n.id || '(root)'}`

const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  isFunction((v as PromiseLike<unknown> | null)?.then)
const isSubscribable = (v: unknown): v is Subscribable =>
  isFunction((v as Subscribable | null)?.subscribe)
const isInterpreter = (v: unknown): v is Interpreter => {
  const i = v as Partial<Interpreter> | null
  return ['start', 'send', 'subscribe'].every(k => isFunction(i?.[k as keyof Interpreter]))
}

/** A clock that only moves when told to: `clock.advance(ms)` fires every timer that falls due. */
export function manualClock() {
  let now = 0
  let next = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    get now() {
      return now
    },
    get pending() {
      return timers.size
    },
    setTimeout(fn: () => void, ms: number) {
      timers.set(++next, { at: now + ms, fn })
      return next
    },
    clearTimeout(handle: unknown) {
      timers.delete(handle as number)
    },
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        let due: [number, { at: number; fn: () => void }] | undefined
        for (const entry of timers)
          if (entry[1].at <= end && (!due || entry[1].at < due[1].at)) due = entry
        if (!due) break
        timers.delete(due[0])
        now = due[1].at
        due[1].fn()
      }
      now = end
    },
  } satisfies Clock & Record<string, unknown>
}

function transition(source: Node, event: string | undefined, targets: Node[]): Transition {
  return { source, event, targets, guard: undefined, actions: [], reenter: false }
}

function matchesEvent(descriptors: string, type: string): boolean {
  return descriptors.split(/\s+/).some(d => {
    if (d === '*' || d === type) return true
    if (!d.endsWith('.*')) return false
    const prefix = d.slice(0, -2)
    return type === prefix || type.startsWith(`${prefix}.`)
  })
}

const isState = (n: Node) => n.type !== 'history'
const isAtomic = (n: Node) => n.type === 'atomic' || n.type === 'final'
const byDocumentOrder = (a: Node, b: Node) => a.order - b.order
const byExitOrder = (a: Node, b: Node) => b.order - a.order

function isDescendant(s: Node, ancestor: Node): boolean {
  for (let p = s.parent; p; p = p.parent) if (p === ancestor) return true
  return false
}

/** Ancestors of `s`, innermost first, stopping before `stop` (or after the root). */
function properAncestors(s: Node, stop: Node | undefined): Node[] {
  const out: Node[] = []
  for (let p = s.parent; p && p !== stop; p = p.parent) out.push(p)
  return out
}

function findLCCA(states: Node[]): Node {
  const [head, ...rest] = states
  for (const anc of properAncestors(head!, undefined)) {
    if (anc.type !== 'compound' && anc.parent) continue
    if (rest.every(s => isDescendant(s, anc))) return anc
  }
  return head!.parent!
}
