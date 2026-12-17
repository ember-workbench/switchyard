// xstate v5 machine JSON in both directions, and xstate config → decorated-class source.
import { isFunction, isString } from '@sindresorhus/is'
import { Machine } from '@switchyard-ts/core'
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
const list = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v])

const mapValues = <T, V>(obj: Record<string, T>, f: (key: string, value: T) => V) =>
  Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, f(k, v)]))

/** Writes the names and targets of one machine id. */
function exporter(id: string) {
  const ref = (path: string) => `#${id}.${path}`

  const transition = (t: TransitionConfig): XStateTransition => {
    const targets = list(t.target).map(ref)
    const actions = names(t.actions)
    return {
      ...(targets.length ? { target: targets.length === 1 ? targets[0]! : targets } : {}),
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

  const node = (cfg: StateConfig, path: string): XStateNode => {
    if (cfg.type === 'history')
      return {
        type: 'history',
        history: cfg.history ?? 'shallow',
        ...(cfg.target ? { target: ref(cfg.target) } : {}),
      }
    const keys = Object.keys(cfg.states ?? {})
    return {
      ...(cfg.type ? { type: cfg.type } : {}),
      ...initialOf(cfg, keys),
      ...actionsOf(cfg),
      ...eventsOf(cfg),
      ...invokes(cfg, path),
      ...(keys.length
        ? { states: mapValues(cfg.states!, (k, c) => node(c, path ? `${path}.${k}` : k)) }
        : {}),
    }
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
function index(json: XStateNode) {
  const machineId = json.id ?? 'machine'
  const byId = new Map<string, string>()
  const parentOf = new Map<string, string>()
  const paths = new Set<string>()
  const visit = (n: XStateNode, path: string) => {
    paths.add(path)
    byId.set(n.id && path ? n.id : path ? `${machineId}.${path}` : machineId, path)
    for (const [k, c] of Object.entries(n.states ?? {})) {
      const child = path ? `${path}.${k}` : k
      parentOf.set(child, path)
      visit(c, child)
    }
  }
  visit(json, '')
  const join = (a: string, b: string) => (a ? `${a}.${b}` : b)
  /** `#id`, `.child` (of the source) or `sibling` (of the source's parent). */
  const resolve = (source: string, target: string): string => {
    let path: string | undefined
    if (target.startsWith('#')) {
      const [id, ...rest] = target.slice(1).split('.')
      // `#Fetch.loading.first` is the machine id plus a path; `#custom.child` is a node id plus one.
      path =
        byId.get(target.slice(1)) ??
        (byId.has(id!) ? join(byId.get(id!)!, rest.join('.')) : undefined)
    } else if (target.startsWith('.')) path = join(source, target.slice(1))
    else path = join(parentOf.get(source) ?? '', target)
    if (path === undefined || !paths.has(path))
      throw new Error(`xstate target "${target}" from "${source || '(root)'}" names no state`)
    return path
  }
  return { machineId, resolve }
}

const named = <F extends (...args: never[]) => unknown>(fn: F, name: string): F =>
  Object.defineProperty(fn, 'name', { value: name })
const actionName = (a: XStateAction) => (isString(a) ? a : a.type)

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
      ...(targets.length ? { target: targets.length === 1 ? targets[0]! : targets } : {}),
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
  const delays = (n: XStateNode, path: string): StateConfig =>
    n.after
      ? {
          after: Object.fromEntries(
            Object.entries(n.after).map(([ms, ts]) => [Number(ms), transitions(path, ts)]),
          ),
        }
      : {}

  const kind = (n: XStateNode): StateConfig =>
    n.type && n.type !== 'atomic' && n.type !== 'compound' ? { type: n.type } : {}

  const node = (n: XStateNode, path: string): StateConfig => {
    if (n.type === 'history')
      return {
        ...kind(n),
        history: n.history ?? 'shallow',
        ...(n.target ? { target: resolve(path, n.target) } : {}),
      }
    return {
      ...kind(n),
      ...(n.initial ? { initial: n.initial } : {}),
      ...actionsOf(n),
      ...eventsOf(n, path),
      ...delays(n, path),
      ...(n.invoke ? { invoke: list(n.invoke).map(inv => invoke(inv, path)) } : {}),
      ...(n.states
        ? { states: mapValues(n.states, (k, c) => node(c, path ? `${path}.${k}` : k)) }
        : {}),
    }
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

const pascal = (s: string) => {
  const p = s
    .replace(/(^|[^a-zA-Z0-9]+)([a-zA-Z0-9])/g, (_m, _sep, c: string) => c.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, '')
  return /^[0-9]/.test(p) ? `_${p}` : p || '_'
}
const isIdentifier = (s: string) => /^[A-Za-z_$][\w$]*$/.test(s)
// Names in the config are data: they go into the source only as escaped literals, identifiers
// or single-line comments, so an imported file can't add code to the class.
const str = (s: string) =>
  `'${JSON.stringify(s).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'`
const ident = (s: string) => (isIdentifier(s) ? s : pascal(s))
const oneLine = (s: string) => s.replace(/[\r\n\u2028\u2029]/g, ' ')
// Machine's own members; an event with one of these names gets a method of another name.
const reserved = new Set(Object.getOwnPropertyNames(Machine.prototype))

/** What `toClassSource` collects while it walks the config. */
interface SourceContext {
  name: string
  resolve: (source: string, target: string) => string
  enums: string[]
  /** State path → `Enum.Member`. */
  exprOf: Map<string, string>
  /** History node path → its parent's path. */
  historyOf: Map<string, string>
  unsupported: string[]
  regions: [string, string][]
  guards: Set<string>
  /** Method name → decorators. */
  events: Map<string, string[]>
  bodies: Map<string, Set<string>>
  members: string[]
  imports: Set<string>
}

const asTransition = (t: string | XStateTransition): XStateTransition =>
  isString(t) ? { target: t } : t
const transitionsOf = (ts: XStateTransitions | undefined) =>
  list<string | XStateTransition>(ts).map(asTransition)
const rootName = (path: string) => path || '(root)'

/** The child keys that become enum members: the initial one first, no history nodes. */
function enumKeys(n: XStateNode): string[] {
  const keys = Object.keys(n.states ?? {}).filter(k => n.states![k]!.type !== 'history')
  if (n.initial && keys.includes(n.initial))
    keys.splice(0, 0, ...keys.splice(keys.indexOf(n.initial), 1))
  return keys
}

/** The options of one enum member, and the enum of its children when it has any. */
function memberOptions(ctx: SourceContext, c: XStateNode, childPath: string) {
  const opts: string[] = []
  let child: string | undefined
  if (c.type === 'parallel')
    ctx.unsupported.push(`state "${childPath}" is parallel; only the root can be`)
  else if (c.states) {
    child = `${ctx.name}${pascal(childPath)}`
    declareEnum(ctx, c, childPath, child)
    opts.push(`children: ${child}`)
    const h = Object.entries(c.states).find(([, s]) => s.type === 'history')
    if (h) {
      opts.push(`history: ${str(h[1].history ?? 'shallow')}`)
      ctx.historyOf.set(`${childPath}.${h[0]}`, childPath)
    }
  }
  if (c.type === 'final') opts.push('final: true')
  return { opts, child }
}

function declareEnum(ctx: SourceContext, n: XStateNode, path: string, className: string) {
  const members: string[] = []
  const children: string[] = []
  for (const k of enumKeys(n)) {
    const childPath = path ? `${path}.${k}` : k
    ctx.exprOf.set(childPath, `${className}.${pascal(k)}`)
    const { opts, child } = memberOptions(ctx, n.states![k]!, childPath)
    if (child) children.push(child)
    members.push(
      `  static ${pascal(k)} = ${className}.of(${str(k)}${opts.length ? `, { ${opts.join(', ')} }` : ''})`,
    )
  }
  const base = children.length ? `State<${children.join(' | ')}>` : 'State'
  ctx.enums.push(
    `export class ${className} extends ${base} {\n  private declare readonly brand: never\n${members.join('\n')}\n}`,
  )
}

function declareRegions(ctx: SourceContext, json: XStateNode) {
  if (json.type !== 'parallel') return declareEnum(ctx, json, '', `${ctx.name}State`)
  for (const [k, r] of Object.entries(json.states ?? {})) {
    if (!isIdentifier(k)) throw new Error(`Region "${oneLine(k)}" is not an identifier`)
    const cls = `${ctx.name}${pascal(k)}`
    declareEnum(ctx, r, k, cls)
    ctx.regions.push([k, cls])
  }
}

function refOf(ctx: SourceContext, path: string) {
  if (ctx.historyOf.has(path)) return `history(${ctx.exprOf.get(ctx.historyOf.get(path)!)})`
  const e = ctx.exprOf.get(path)
  if (!e) throw new Error(`No state expression for "${path}"`)
  return e
}
const regionOf = (ctx: SourceContext, path: string) =>
  ctx.regions.length ? path.split('.')[0] : undefined

/** The decorator options of a transition, or `undefined` for one that the DSL cannot express. */
function options(
  ctx: SourceContext,
  source: string | undefined,
  t: XStateTransition,
  where: string,
) {
  const targets = list(t.target).map(x => ctx.resolve(source ?? '', x))
  if (targets.length > 1) {
    ctx.unsupported.push(`${where} has several targets`)
    return undefined
  }
  const target = targets[0]
  const parts: string[] = []
  const region = regionOf(ctx, target ?? source ?? '')
  if (region) parts.push(`in: ${str(region)}`)
  if (source !== undefined) parts.push(`from: ${refOf(ctx, source)}`)
  if (target !== undefined) {
    if (ctx.historyOf.has(target)) ctx.imports.add('history')
    parts.push(`to: ${refOf(ctx, target)}`)
  }
  if (t.guard) {
    const g = isString(t.guard) ? t.guard : t.guard.type
    ctx.guards.add(g)
    parts.push(`guard: ${str(g)}`)
  }
  if (t.reenter) parts.push('reenter: true')
  return `{ ${parts.join(', ')} }`
}

function addEvent(ctx: SourceContext, event: string, t: XStateTransition, path: string) {
  const opts = options(ctx, path || undefined, t, `"${event}" on "${rootName(path)}"`)
  if (!opts) return
  ctx.imports.add('transition')
  // `stop` or `media.ended` cannot be the method's name; the method says which event it sends.
  const method = isIdentifier(event) && !reserved.has(event) ? event : `on${pascal(event)}`
  const decorator = method === event ? opts : opts.replace('{ ', `{ event: ${str(event)}, `)
  ctx.events.set(method, [...(ctx.events.get(method) ?? []), `  @transition(${decorator})`])
  const body = ctx.bodies.get(method) ?? ctx.bodies.set(method, new Set()).get(method)!
  for (const a of list(t.actions)) body.add(actionName(a))
}

function walkOn(ctx: SourceContext, n: XStateNode, path: string) {
  for (const [event, ts] of Object.entries(n.on ?? {}))
    for (const t of transitionsOf(ts)) addEvent(ctx, event, t, path)
}

function walkAlways(ctx: SourceContext, n: XStateNode, path: string) {
  transitionsOf(n.always).forEach((t, i) => {
    const opts = options(ctx, path || undefined, t, `always on "${rootName(path)}"`)
    if (!opts) return
    ctx.imports.add('always')
    ctx.members.push(`  @always(${opts})\n  always${pascal(path || 'root')}${i || ''}() {}`)
  })
}

function walkAfter(ctx: SourceContext, n: XStateNode, path: string) {
  for (const [ms, ts] of Object.entries(n.after ?? {})) {
    for (const t of transitionsOf(ts)) {
      const opts = options(ctx, path || undefined, t, `after ${ms} on "${rootName(path)}"`)
      if (!opts) continue
      ctx.imports.add('after')
      // A key that isn't a number names a delay: a getter, as `@after('getterName')` reads it.
      const delay = /^\d+$/.test(ms) ? ms : str(ms)
      ctx.members.push(
        `  @after(${delay}, ${opts})\n  after${pascal(ms)}${pascal(path || 'root')}() {}`,
      )
    }
  }
}

function walkEntryExit(ctx: SourceContext, n: XStateNode, path: string) {
  for (const [kind, deco] of [
    ['entry', 'onEntry'],
    ['exit', 'onExit'],
  ] as const) {
    for (const a of list(n[kind])) {
      ctx.imports.add(deco)
      const region = regionOf(ctx, path)
      ctx.members.push(
        `  @${deco}(${refOf(ctx, path)}${region ? `, { in: ${str(region)} }` : ''})\n  ${ident(actionName(a))}() {}`,
      )
    }
  }
}

/** The `onDone` and `onError` options of an invoke: the first target of each. */
function invokeOptions(ctx: SourceContext, inv: XStateInvoke, path: string) {
  const opts: string[] = []
  if (inv.id && inv.id !== inv.src) opts.push(`id: ${str(inv.id)}`)
  for (const [k, ts] of [
    ['onDone', inv.onDone],
    ['onError', inv.onError],
  ] as const) {
    const t = ts && list<string | XStateTransition>(ts)[0]
    if (!t) continue
    const target = list(isString(t) ? t : t.target)[0]
    if (target) opts.push(`${k}: ${refOf(ctx, ctx.resolve(path, target))}`)
  }
  return opts
}

function walkInvoke(ctx: SourceContext, n: XStateNode, path: string) {
  for (const inv of list(n.invoke)) {
    ctx.imports.add('invoke')
    const opts = invokeOptions(ctx, inv, path)
    ctx.members.push(
      `  @invoke(${refOf(ctx, path)}${opts.length ? `, { ${opts.join(', ')} }` : ''})\n  async ${ident(inv.src)}(_signal: AbortSignal) {\n    // TODO: the "${oneLine(inv.src)}" actor\n  }`,
    )
  }
}

function walk(ctx: SourceContext, n: XStateNode, path: string) {
  walkOn(ctx, n, path)
  walkAlways(ctx, n, path)
  walkAfter(ctx, n, path)
  if (path) {
    walkEntryExit(ctx, n, path)
    walkInvoke(ctx, n, path)
  } else if (n.entry || n.exit || n.invoke) ctx.unsupported.push('root entry, exit and invoke')
  if ((n as { onDone?: unknown }).onDone) ctx.unsupported.push(`onDone of "${rootName(path)}"`)
  for (const [k, c] of Object.entries(n.states ?? {}))
    if (c.type !== 'history') walk(ctx, c, path ? `${path}.${k}` : k)
}

const methodsOf = (ctx: SourceContext) =>
  [...ctx.events].map(([event, decorators]) => {
    const acts = [...(ctx.bodies.get(event) ?? [])]
    const body = acts.length ? `\n    // xstate actions: ${oneLine(acts.join(', '))}\n  ` : ''
    return `${decorators.join('\n')}\n  ${event}() {${body}}`
  })

const gettersOf = (ctx: SourceContext) =>
  [...ctx.guards].map(g =>
    isIdentifier(g)
      ? `  get ${g}(): boolean {\n    return false // TODO: the "${g}" guard\n  }`
      : `  // TODO: guard "${oneLine(g)}" is not a getter name`,
  )

function renderClass(ctx: SourceContext) {
  const { name, regions } = ctx
  if (regions.length) ctx.imports.add('region')
  const fields = regions.map(([k, cls]) => `  @region(${cls}) accessor ${k}!: ${cls}`)
  const stateType = regions.length
    ? `{ ${regions.map(([k, cls]) => `${k}: ${cls}`).join('; ')} }`
    : `${name}State`
  const body = [...fields, ...gettersOf(ctx), ...methodsOf(ctx), ...ctx.members].join('\n\n')
  return [
    '// Generated by @switchyard-ts/interop from an xstate config.',
    `import { ${[...ctx.imports].sort().join(', ')} } from '@switchyard-ts/core'`,
    '',
    ctx.enums.join('\n\n'),
    '',
    ...(ctx.unsupported.length
      ? [`// Not converted: ${oneLine(ctx.unsupported.join('; '))}.`, '']
      : []),
    `export class ${name} extends Machine<${stateType}> {`,
    body,
    '}',
    '',
  ].join('\n')
}

/**
 * TypeScript source for a decorated Switchyard class equivalent to an xstate config. Guards
 * become getter stubs and invoked actors async method stubs, each marked TODO; transition
 * actions are listed in the event method's body. What the DSL cannot express yet (nested
 * parallel states, multiple targets, compound onDone) is left as a
 * comment rather than guessed.
 */
export function toClassSource(json: XStateNode, name = pascal(json.id ?? 'Machine')): string {
  const ctx: SourceContext = {
    name,
    resolve: index(json).resolve,
    enums: [],
    exprOf: new Map(),
    historyOf: new Map(),
    unsupported: [],
    regions: [],
    guards: new Set(),
    events: new Map(),
    bodies: new Map(),
    members: [],
    imports: new Set(['Machine', 'State']),
  }
  declareRegions(ctx, json)
  walk(ctx, json, '')
  return renderClass(ctx)
}
