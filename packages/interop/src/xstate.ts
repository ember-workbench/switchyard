// xstate v5 machine JSON in both directions, and xstate config → decorated-class source.
import { isFunction, isString } from '@sindresorhus/is'
import type {
  Action,
  Guard,
  InvokeConfig,
  MachineConfig,
  StateConfig,
  TransitionConfig,
} from '@switchyard-ts/core'

/** The JSON subset of an xstate v5 machine config: names stand in for guards, actions and actors. */
export interface XStateNode {
  id?: string
  type?: 'atomic' | 'compound' | 'parallel' | 'final' | 'history'
  initial?: string
  history?: 'shallow' | 'deep'
  target?: string
  states?: Record<string, XStateNode>
  on?: Record<string, XStateTransitions>
  always?: XStateTransitions
  after?: Record<string, XStateTransitions>
  entry?: XStateAction | XStateAction[]
  exit?: XStateAction | XStateAction[]
  invoke?: XStateInvoke | XStateInvoke[]
}
/** An xstate action: its name, or `{ type: name }`. */
export type XStateAction = string | { type: string }
/** One xstate transition, its target absolute (`#Id.path`) when Switchyard writes it. */
export interface XStateTransition {
  target?: string | string[]
  guard?: string | { type: string }
  actions?: XStateAction | XStateAction[]
  reenter?: boolean
}
/** A target, one transition, or a list tried in order: each form xstate accepts for `on`, `always` and `after`. */
export type XStateTransitions = string | XStateTransition | (string | XStateTransition)[]
/** An xstate invoke: the actor by its `src` name, with its done and error transitions. */
export interface XStateInvoke {
  id?: string
  src: string
  onDone?: XStateTransitions
  onError?: XStateTransitions
}

type MachineClass = (abstract new (...args: never[]) => unknown) & { toConfig(): MachineConfig }

const names = (fns: { name: string }[] | undefined) => (fns ?? []).map(f => f.name).filter(Boolean)
export const list = <T>(v: T | T[] | undefined): T[] =>
  v === undefined ? [] : Array.isArray(v) ? v : [v]

/** `a.b`, or `b` when `a` is the root. */
export const joinPath = (a: string, b: string) => (a ? `${a}.${b}` : b)

/** One target as a string, several as a list, none as no field. */
export const targetField = (targets: string[]): { target?: string | string[] } => {
  const [first, ...rest] = targets
  if (first === undefined) return {}
  return { target: rest.length ? targets : first }
}

const mapValues = <T, V>(obj: Record<string, T>, f: (key: string, value: T) => V) =>
  Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, f(k, v)]))

/** Writes the names and targets of one machine id. */
function exporter(id: string) {
  const ref = (path: string) => `#${id}.${path}`

  const transition = (t: TransitionConfig): XStateTransition => {
    const actions = names(t.actions)
    return {
      ...targetField(list(t.target).map(ref)),
      ...(t.guard?.name ? { guard: t.guard.name } : {}),
      ...(actions.length ? { actions } : {}),
      ...(t.reenter ? { reenter: true } : {}),
    }
  }
  const transitions = (ts: TransitionConfig | TransitionConfig[]) => list(ts).map(transition)

  const invokes = (cfg: StateConfig, path: string): Partial<XStateNode> =>
    cfg.invoke
      ? {
          invoke: cfg.invoke.map((inv, i) => {
            const invId = inv.id ?? `${path || '(root)'}:invocation[${i}]`
            return {
              id: invId,
              src: invId,
              ...(inv.onDone ? { onDone: transition(inv.onDone) } : {}),
              ...(inv.onError ? { onError: transition(inv.onError) } : {}),
            }
          }),
        }
      : {}

  const initialOf = (cfg: StateConfig, keys: string[]): Partial<XStateNode> =>
    keys.length && cfg.type !== 'parallel'
      ? { initial: cfg.initial ?? keys.find(k => cfg.states![k]!.type !== 'history')! }
      : {}

  const actionsOf = (cfg: StateConfig): Partial<XStateNode> => ({
    ...(names(cfg.entry).length ? { entry: names(cfg.entry) } : {}),
    ...(names(cfg.exit).length ? { exit: names(cfg.exit) } : {}),
  })

  const eventsOf = (cfg: StateConfig): Partial<XStateNode> => ({
    ...(cfg.on ? { on: mapValues(cfg.on, (_e, ts) => transitions(ts)) } : {}),
    ...(cfg.always ? { always: transitions(cfg.always) } : {}),
    ...(cfg.after ? { after: mapValues(cfg.after, (_ms, ts) => transitions(ts)) } : {}),
  })

  /** A state without its child states. */
  const stateOf = (cfg: StateConfig, path: string): XStateNode => ({
    ...(cfg.type ? { type: cfg.type } : {}),
    ...initialOf(cfg, Object.keys(cfg.states ?? {})),
    ...actionsOf(cfg),
    ...eventsOf(cfg),
    ...invokes(cfg, path),
  })

  const node = (cfg: StateConfig, path: string): XStateNode => {
    if (cfg.type === 'history')
      return {
        type: 'history',
        history: cfg.history ?? 'shallow',
        ...(cfg.target ? { target: ref(cfg.target) } : {}),
      }
    const out = stateOf(cfg, path)
    // A loop, not a callback: each level of the config costs one stack frame.
    const states: [string, XStateNode][] = []
    for (const [k, c] of Object.entries(cfg.states ?? {}))
      states.push([k, node(c, joinPath(path, k))])
    if (states.length) out.states = Object.fromEntries(states)
    return out
  }
  return node
}

/**
 * A Switchyard machine as xstate v5 JSON, for Stately Studio and xstate's visualisers. Targets
 * are absolute (`#Fetch.loading.first`); guards, actions and actors are their names.
 */
export function toXState(input: MachineClass | MachineConfig, machineId?: string): XStateNode {
  const isClass = isFunction(input)
  const id = machineId ?? (isClass ? input.name : 'machine')
  const cfg = isClass ? input.toConfig() : input
  return { id, ...exporter(id)(cfg, '') }
}

/** The guards, actions and actors {@link fromXState} puts in place of the names in the JSON. */
export interface Implementations {
  guards?: Record<string, Guard>
  actions?: Record<string, Action>
  /** Invoke sources by `src` name. */
  actors?: Record<string, InvokeConfig['src']>
}

/** Walks an xstate config, giving every node its dotted path and resolving xstate targets. */
export function index(json: XStateNode) {
  const machineId = json.id ?? 'machine'
  const byId = new Map<string, string>()
  const parentOf = new Map<string, string>()
  const paths = new Set<string>()
  const visit = (n: XStateNode, path: string) => {
    paths.add(path)
    byId.set(n.id && path ? n.id : path ? `${machineId}.${path}` : machineId, path)
    for (const [k, c] of Object.entries(n.states ?? {})) {
      const child = joinPath(path, k)
      parentOf.set(child, path)
      visit(c, child)
    }
  }
  visit(json, '')
  /** `Fetch.loading.first` is the machine id plus a path; `custom.child` is a node id plus one. */
  const pathOfId = (ref: string) => {
    const [id, ...rest] = ref.split('.')
    const base = byId.get(id!)
    return byId.get(ref) ?? (base === undefined ? undefined : joinPath(base, rest.join('.')))
  }
  const pathOf = (source: string, target: string) => {
    if (target.startsWith('#')) return pathOfId(target.slice(1))
    if (target.startsWith('.')) return joinPath(source, target.slice(1))
    return joinPath(parentOf.get(source) ?? '', target)
  }
  /** `#id`, `.child` (of the source) or `sibling` (of the source's parent). */
  const resolve = (source: string, target: string): string => {
    const path = pathOf(source, target)
    if (path === undefined || !paths.has(path))
      throw new Error(`xstate target "${target}" from "${source || '(root)'}" names no state`)
    return path
  }
  return { machineId, resolve }
}

const named = <F extends (...args: never[]) => unknown>(fn: F, name: string): F =>
  Object.defineProperty(fn, 'name', { value: name })
export const actionName = (a: XStateAction) => (isString(a) ? a : a.type)

/** Reads the names of one config with its implementations. */
function importer(json: XStateNode, implementations: Implementations) {
  const { resolve } = index(json)
  const action = (a: XStateAction): Action => {
    const n = actionName(a)
    return implementations.actions?.[n] ?? named(() => {}, n)
  }
  const guard = (g: string | { type: string }): Guard => {
    const n = isString(g) ? g : g.type
    const fn = implementations.guards?.[n]
    if (!fn) throw new Error(`xstate guard "${n}" has no implementation`)
    return named((e => fn(e)) as Guard, n)
  }
  const transition = (source: string, t: string | XStateTransition): TransitionConfig => {
    const obj: XStateTransition = isString(t) ? { target: t } : t
    const targets = list(obj.target).map(x => resolve(source, x))
    return {
      ...targetField(targets),
      ...(obj.guard ? { guard: guard(obj.guard) } : {}),
      ...(obj.actions ? { actions: list(obj.actions).map(action) } : {}),
      // xstate v5 and Switchyard share the default: no re-entry for a descendant target.
      ...(obj.reenter ? { reenter: true } : {}),
    }
  }
  const transitions = (source: string, ts: XStateTransitions) =>
    list<string | XStateTransition>(ts).map(t => transition(source, t))

  const invoke = (inv: XStateInvoke, path: string): InvokeConfig => {
    const src = implementations.actors?.[inv.src]
    if (!src) throw new Error(`xstate actor "${inv.src}" has no implementation`)
    return {
      ...(inv.id ? { id: inv.id } : {}),
      src,
      ...(inv.onDone ? { onDone: transitions(path, inv.onDone)[0]! } : {}),
      ...(inv.onError ? { onError: transitions(path, inv.onError)[0]! } : {}),
    }
  }

  const actionsOf = (n: XStateNode): StateConfig => ({
    ...(n.entry ? { entry: list(n.entry).map(action) } : {}),
    ...(n.exit ? { exit: list(n.exit).map(action) } : {}),
  })

  const eventsOf = (n: XStateNode, path: string): StateConfig => ({
    ...(n.on ? { on: mapValues(n.on, (_e, ts) => transitions(path, ts)) } : {}),
    ...(n.always ? { always: transitions(path, n.always) } : {}),
  })
  // A key that is not a number names a delay, as in `toXState`.
  const delayKey = (key: string) => (Number.isNaN(Number(key)) ? key : Number(key))
  const delays = (n: XStateNode, path: string): StateConfig =>
    n.after
      ? {
          after: Object.fromEntries(
            Object.entries(n.after).map(([key, ts]) => [delayKey(key), transitions(path, ts)]),
          ),
        }
      : {}

  const kind = (n: XStateNode): StateConfig =>
    n.type && n.type !== 'atomic' && n.type !== 'compound' ? { type: n.type } : {}

  /** A state without its child states. */
  const stateOf = (n: XStateNode, path: string): StateConfig => ({
    ...kind(n),
    ...(n.initial ? { initial: n.initial } : {}),
    ...actionsOf(n),
    ...eventsOf(n, path),
    ...delays(n, path),
    ...(n.invoke ? { invoke: list(n.invoke).map(inv => invoke(inv, path)) } : {}),
  })

  const node = (n: XStateNode, path: string): StateConfig => {
    if (n.type === 'history')
      return {
        ...kind(n),
        history: n.history ?? 'shallow',
        ...(n.target ? { target: resolve(path, n.target) } : {}),
      }
    const out = stateOf(n, path)
    if (!n.states) return out
    // A loop, not a callback: each level of the config costs one stack frame.
    const states: [string, StateConfig][] = []
    for (const [k, c] of Object.entries(n.states)) states.push([k, node(c, joinPath(path, k))])
    out.states = Object.fromEntries(states)
    return out
  }
  return node
}

/**
 * An xstate config as a Switchyard interpreter config. Guards, actions and actors are looked up
 * by name in `implementations`; a missing guard or actor throws, a missing action is a no-op.
 */
export function fromXState(json: XStateNode, implementations: Implementations = {}): MachineConfig {
  return importer(json, implementations)(json, '')
}
