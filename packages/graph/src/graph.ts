// The diagram model, read from a machine config. Labels come from the names the compiler gives
// guards and actions (see core's `named`), so hand-written configs label the same way.
import { isFunction } from '@sindresorhus/is'
import type {
  Action,
  InvokeConfig,
  Machine,
  MachineConfig,
  StateConfig,
  TransitionConfig,
} from '@switchyard-ts/core'

/** A state's kind, as SCXML names them; `atomic` has no children. */
export type StateType = 'atomic' | 'compound' | 'parallel' | 'final' | 'history'

/** One state in a {@link Graph}, with its children nested under it. */
export interface GraphState {
  /** The state's path, `''` for the root. */
  id: string
  key: string
  type: StateType
  /** A compound state's initial child, by id. */
  initial?: string
  /** For history states. */
  history?: 'shallow' | 'deep'
  entry: string[]
  exit: string[]
  /** Ids of the actors this state invokes. */
  invoke: string[]
  children: GraphState[]
}

/** The label of a history state: `H*` for a deep one. */
export const historyLabel = (s: GraphState) => (s.history === 'deep' ? 'H*' : 'H')

/** One transition in a {@link Graph}, between states named by id. */
export interface GraphTransition {
  source: string
  /** Undefined for a targetless transition. */
  target?: string
  /** The event as written: a method name, `always`, `after 5000ms`, `done: load`, `error: load`. */
  event: string
  guard?: string
  actions: string[]
  /** `event [guard] / actions`, leaving out an action named after its own event. */
  label: string
}

/**
 * A machine's states and transitions, as {@link toGraph} reads them: the model every text and
 * SVG renderer draws from.
 */
export interface Graph {
  name: string
  root: GraphState
  transitions: GraphTransition[]
}

/** A Machine subclass: anything with the static `toConfig()` that Machine provides. */
export type MachineClass = (abstract new (...args: never[]) => Machine<unknown>) & {
  /** The interpreter config the class's decorators compile to. */
  toConfig(): MachineConfig
}

const stateType = (cfg: StateConfig, keys: string[], id: string): StateType =>
  cfg.type ?? (keys.length || !id ? 'compound' : 'atomic')

const childId = (id: string, key: string) => (id ? `${id}.${key}` : key)

/** A compound state's initial child, by id: the first child that is not a history state. */
function initialOf(cfg: StateConfig, keys: string[], id: string): string | undefined {
  const initial = cfg.initial ?? keys.find(k => cfg.states![k]!.type !== 'history')
  return initial ? childId(id, initial) : undefined
}

/** The names of the actions. A hand-written config can have an action with no name. */
const actionNames = (actions: Action[] | undefined) =>
  (actions ?? []).map(a => a.name).filter(Boolean)

function transitionOf(id: string, event: string, t: TransitionConfig): GraphTransition {
  const actions = actionNames(t.actions).filter(a => a !== event)
  const guard = t.guard?.name || undefined
  const target = [t.target ?? []].flat()[0]
  return {
    source: id,
    ...(target !== undefined ? { target } : {}),
    event,
    ...(guard ? { guard } : {}),
    actions,
    label: `${event}${guard ? ` [${guard}]` : ''}${actions.length ? ` / ${actions.join(', ')}` : ''}`,
  }
}

const delayEvent = (ms: string) => (/^\d+$/.test(ms) ? `after ${ms}ms` : `after ${ms}`)

type Listed = [event: string, t: TransitionConfig]

/** The transitions of `on` or `after`, each with its event as the diagram names it. */
const keyed = (
  entries: Record<string, TransitionConfig | TransitionConfig[]> | undefined,
  eventOf: (key: string) => string,
): Listed[] =>
  Object.entries(entries ?? {}).flatMap(([key, ts]) =>
    [ts].flat().map((t): Listed => [eventOf(key), t]),
  )

const ofInvoke = ({ onDone, onError }: InvokeConfig, id: string): Listed[] => [
  ...(onDone ? [[`done: ${id}`, onDone] satisfies Listed] : []),
  ...(onError ? [[`error: ${id}`, onError] satisfies Listed] : []),
]

/** The transitions a state config declares, in document order: `on`, `always`, `after`, invokes. */
function transitionsOf(cfg: StateConfig, id: string, invokeIds: string[]): GraphTransition[] {
  const listed: Listed[] = [
    ...keyed(cfg.on, event => event),
    ...[...(cfg.always ?? [])].map((t): Listed => ['always', t]),
    ...keyed(cfg.after, delayEvent),
    ...(cfg.invoke ?? []).flatMap((inv, i) => ofInvoke(inv, invokeIds[i]!)),
  ]
  return listed.map(([event, t]) => transitionOf(id, event, t))
}

const invokeIdsOf = (cfg: StateConfig, id: string) =>
  (cfg.invoke ?? []).map((inv, i) => inv.id ?? `${id || '(root)'}:invocation[${i}]`)

/** The fields that only a history state or a compound state has. */
function detailsOf(
  type: StateType,
  cfg: StateConfig,
  keys: string[],
  id: string,
): Pick<GraphState, 'history' | 'initial'> {
  if (type === 'history') return { history: cfg.history ?? 'shallow' }
  if (type !== 'compound' || !keys.length) return {}
  const initial = initialOf(cfg, keys, id)
  return initial ? { initial } : {}
}

function walk(
  cfg: StateConfig,
  key: string,
  id: string,
  transitions: GraphTransition[],
): GraphState {
  const keys = Object.keys(cfg.states ?? {})
  const type = stateType(cfg, keys, id)
  const state: GraphState = {
    id,
    key,
    type,
    entry: actionNames(cfg.entry),
    exit: actionNames(cfg.exit),
    invoke: invokeIdsOf(cfg, id),
    children: [],
    ...detailsOf(type, cfg, keys, id),
  }
  transitions.push(...transitionsOf(cfg, id, state.invoke))
  state.children = keys.map(k => walk(cfg.states![k]!, k, childId(id, k), transitions))
  return state
}

/** The graph of a Machine class, or of a plain interpreter config. */
export function toGraph(input: MachineClass | MachineConfig, name?: string): Graph {
  const isClass = isFunction(input)
  const config = isClass ? input.toConfig() : input
  const transitions: GraphTransition[] = []
  const root = walk(config, '', '', transitions)
  return { name: name ?? (isClass ? input.name : 'machine'), root, transitions }
}

/** Every state in document order, the root first. */
export function states(graph: Graph): GraphState[] {
  const out: GraphState[] = []
  const visit = (s: GraphState) => {
    out.push(s)
    s.children.forEach(visit)
  }
  visit(graph.root)
  return out
}

/** What {@link describeInterface} returns: the events, guards, actions and invokes of a machine. */
export interface MachineInterface {
  name: string
  /** Events (the machine's event methods) and the states that handle them. */
  events: { name: string; from: string[] }[]
  guards: string[]
  /** Entry, exit and eventless/delayed actions, with where they run. */
  actions: { name: string; on: string }[]
  invokes: { id: string; state: string }[]
}

const internal = (event: string) => /^(always|after |done: |error: )/.test(event)

/**
 * The machine's interface: what you can call, what it checks, what it runs. Payload types exist
 * only at compile time; the build-time CLI adds them.
 */
export function describeInterface(
  input: MachineClass | MachineConfig,
  name?: string,
): MachineInterface {
  const graph = toGraph(input, name)
  const all = states(graph)
  return {
    name: graph.name,
    events: eventsOf(graph),
    guards: [...new Set(graph.transitions.flatMap(t => (t.guard ? [t.guard] : [])))],
    actions: [...internalActions(graph), ...stateActions(all)],
    invokes: all.flatMap(s => s.invoke.map(id => ({ id, state: s.id }))),
  }
}

function eventsOf(graph: Graph): MachineInterface['events'] {
  const events = new Map<string, string[]>()
  for (const t of graph.transitions) {
    if (internal(t.event)) continue
    events.set(t.event, [...(events.get(t.event) ?? []), t.source || '*'])
  }
  return [...events].map(([name, from]) => ({ name, from }))
}

/** Actions of eventless, delayed and invoke transitions. */
function internalActions(graph: Graph): MachineInterface['actions'] {
  return graph.transitions
    .filter(t => internal(t.event))
    .flatMap(t => t.actions.map(a => ({ name: a, on: `${t.event} in ${t.source || '(root)'}` })))
}

function stateActions(all: GraphState[]): MachineInterface['actions'] {
  return all.flatMap(s => [
    ...s.entry.map(a => ({ name: a, on: `entry ${s.id || '(root)'}` })),
    ...s.exit.map(a => ({ name: a, on: `exit ${s.id || '(root)'}` })),
  ])
}

/** One machine in the live actor tree that {@link topology} returns. */
export interface ActorNode {
  id: string
  machine: string
  /** Active state paths. */
  configuration: string[]
  children: ActorNode[]
}

/** The live actor tree under `machine`: its running spawned and invoked child machines. */
export function topology(machine: Machine<unknown>, id = '(root)'): ActorNode {
  return {
    id,
    machine: machine.constructor.name,
    configuration: machine.snapshot().configuration,
    children: [...machine.actors].map(([childId, child]) => topology(child, childId)),
  }
}
