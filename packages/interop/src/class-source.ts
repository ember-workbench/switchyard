// xstate config → decorated-class source.
import { isString } from '@sindresorhus/is'
import { Machine } from '@switchyard-ts/core'
import {
  actionName,
  index,
  joinPath,
  list,
  type XStateInvoke,
  type XStateNode,
  type XStateTransition,
  type XStateTransitions,
} from './xstate.js'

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
/** `base`, or `base2`, `base3`…: the first name that `taken` does not have. Adds it to `taken`. */
function unique(taken: Set<string>, base: string): string {
  let name = base
  for (let n = 2; taken.has(name); n++) name = `${base}${n}`
  taken.add(name)
  return name
}
const oneLine = (s: string) => s.replace(/[\r\n\u2028\u2029]/g, ' ')
// Machine's own members; an event with one of these names gets a method of another name.
const reserved = new Set(Object.getOwnPropertyNames(Machine.prototype))
// What the source imports from core. A class with one of these names would hide the import.
const imported = new Set(
  'Machine State after always history invoke onEntry onExit region transition'.split(' '),
)

/** A method to write that is not an event: an action, an actor, or an eventless transition. */
interface Member {
  base: string
  /** Goes after `base` when an event or a member of Machine has that name. */
  suffix: string
  /** Each gives its text for the final name of the method. */
  decorators: ((name: string) => string)[]
  /** The names of the xstate actions, for the comment in the body. */
  actions: Set<string>
  /** The `src` of an actor. */
  src?: string
}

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
  members: Map<string, Member>
  /** The names of the delays: each needs a getter. */
  delays: Set<string>
  /** The class names in the source. */
  classes: Set<string>
  imports: Set<string>
}

/** Adds a decorator to the method for `key`. One method has all the decorators of its key. */
function addMember(
  ctx: SourceContext,
  key: string,
  method: Pick<Member, 'base' | 'suffix' | 'src'>,
  decorator: (name: string) => string,
): Member {
  const member = ctx.members.get(key) ?? { ...method, decorators: [], actions: new Set<string>() }
  ctx.members.set(key, member)
  member.decorators.push(decorator)
  return member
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
    child = unique(ctx.classes, `${ctx.name}${pascal(childPath)}`)
    declareEnum(ctx, { node: c, path: childPath, className: child })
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

/** One enum to write: the node that has the states, its path, and the class name. */
interface EnumSite {
  node: XStateNode
  path: string
  className: string
}

function declareEnum(ctx: SourceContext, site: EnumSite) {
  const { node: n, path, className } = site
  const members: string[] = []
  const children: string[] = []
  const names = new Set<string>()
  for (const k of enumKeys(n)) {
    const childPath = joinPath(path, k)
    const member = unique(names, pascal(k))
    ctx.exprOf.set(childPath, `${className}.${member}`)
    const { opts, child } = memberOptions(ctx, n.states![k]!, childPath)
    if (child) children.push(child)
    members.push(
      `  static ${member} = ${className}.of(${str(k)}${opts.length ? `, { ${opts.join(', ')} }` : ''})`,
    )
  }
  const base = children.length ? `State<${children.join(' | ')}>` : 'State'
  ctx.enums.push(
    `export class ${className} extends ${base} {\n  private declare readonly brand: never\n${members.join('\n')}\n}`,
  )
}

function declareRegions(ctx: SourceContext, json: XStateNode) {
  if (json.type !== 'parallel')
    return declareEnum(ctx, {
      node: json,
      path: '',
      className: unique(ctx.classes, `${ctx.name}State`),
    })
  for (const [k, r] of Object.entries(json.states ?? {})) {
    if (!isIdentifier(k)) throw new Error(`Region "${oneLine(k)}" is not an identifier`)
    const cls = unique(ctx.classes, `${ctx.name}${pascal(k)}`)
    declareEnum(ctx, { node: r, path: k, className: cls })
    ctx.regions.push([k, cls])
    if (r.type === 'parallel')
      ctx.unsupported.push(`region "${k}" is parallel; only the root can be`)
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
/** True for the path of a region: a region is a field, so no expression names it. */
const isRegion = (ctx: SourceContext, path: string | undefined) =>
  ctx.regions.some(([k]) => k === path)
const hasState = (ctx: SourceContext, path: string) =>
  ctx.exprOf.has(path) || ctx.historyOf.has(path)

/** The region for `in`. Each region has its own enum, so a transition between two needs none. */
function placeRegion(ctx: SourceContext, source: string | undefined, target: string | undefined) {
  const region = regionOf(ctx, target ?? source ?? '')
  const crosses = source !== undefined && regionOf(ctx, source) !== region
  return crosses ? undefined : region
}

/** The `in`, `from` and `to` parts of a decorator: where the transition goes. */
function placeParts(ctx: SourceContext, source: string | undefined, target: string | undefined) {
  const parts: string[] = []
  const region = placeRegion(ctx, source, target)
  if (region) parts.push(`in: ${str(region)}`)
  if (source !== undefined && !isRegion(ctx, source)) parts.push(`from: ${refOf(ctx, source)}`)
  if (target !== undefined) {
    if (ctx.historyOf.has(target)) ctx.imports.add('history')
    parts.push(`to: ${refOf(ctx, target)}`)
  }
  return parts
}

/** The state that a transition leaves, and the words that name it in a message. */
interface TransitionSite {
  source: string | undefined
  where: string
}

/** Why the DSL cannot express a transition to `targets`, or `undefined` when it can. */
function refusal(ctx: SourceContext, source: string | undefined, targets: string[]) {
  if (targets.length > 1) return 'has several targets'
  const [target] = targets
  if (target === undefined) return undefined
  if (!hasState(ctx, target)) return `targets "${rootName(target)}", which has no enum member`
  const leaves = isRegion(ctx, source) && regionOf(ctx, target) !== source
  return leaves ? `leaves its region for "${target}"` : undefined
}

/** The decorator options of a transition, or `undefined` for one that the DSL cannot express. */
function options(ctx: SourceContext, t: XStateTransition, site: TransitionSite) {
  const { source, where } = site
  const targets = list(t.target).map(x => ctx.resolve(source ?? '', x))
  const refused = refusal(ctx, source, targets)
  if (refused) {
    ctx.unsupported.push(`${where} ${refused}`)
    return undefined
  }
  const parts = placeParts(ctx, source, targets[0])
  if (t.guard) {
    const g = isString(t.guard) ? t.guard : t.guard.type
    ctx.guards.add(g)
    parts.push(`guard: ${str(g)}`)
  }
  if (t.reenter) parts.push('reenter: true')
  return `{ ${parts.join(', ')} }`
}

/** `stop` or `media.ended` cannot be the method's name; the method says which event it sends. */
const methodOf = (event: string) =>
  isIdentifier(event) && !reserved.has(event) ? event : `on${pascal(event)}`

function addEvent(ctx: SourceContext, t: XStateTransition, at: { event: string; path: string }) {
  const { event, path } = at
  const opts = options(ctx, t, {
    source: path || undefined,
    where: `"${event}" on "${rootName(path)}"`,
  })
  if (!opts) return
  ctx.imports.add('transition')
  const method = methodOf(event)
  const decorator = method === event ? opts : opts.replace('{ ', () => `{ event: ${str(event)}, `)
  ctx.events.set(method, [...(ctx.events.get(method) ?? []), `  @transition(${decorator})`])
  const body = ctx.bodies.get(method) ?? ctx.bodies.set(method, new Set()).get(method)!
  for (const a of list(t.actions)) body.add(actionName(a))
}

function walkOn(ctx: SourceContext, n: XStateNode, path: string) {
  for (const [event, ts] of Object.entries(n.on ?? {}))
    for (const t of transitionsOf(ts)) addEvent(ctx, t, { event, path })
}

/** Adds the method of an eventless or delayed transition. */
function addStep(ctx: SourceContext, base: string, decorator: string, t: XStateTransition) {
  const { actions } = addMember(ctx, base, { base, suffix: '' }, () => decorator)
  for (const a of list(t.actions)) actions.add(actionName(a))
}

function walkAlways(ctx: SourceContext, n: XStateNode, path: string) {
  transitionsOf(n.always).forEach((t, i) => {
    const opts = options(ctx, t, {
      source: path || undefined,
      where: `always on "${rootName(path)}"`,
    })
    if (!opts) return
    ctx.imports.add('always')
    const base = `always${pascal(path || 'root')}${i || ''}`
    addStep(ctx, base, `@always(${opts})`, t)
  })
}

/** A key that is not a number names a delay: a getter, as `@after('getterName')` reads it. */
function delayOf(ctx: SourceContext, key: string) {
  if (/^\d+$/.test(key)) return key
  ctx.delays.add(key)
  return str(key)
}

function walkAfter(ctx: SourceContext, n: XStateNode, path: string) {
  for (const [ms, ts] of Object.entries(n.after ?? {})) {
    for (const t of transitionsOf(ts)) {
      const opts = options(ctx, t, {
        source: path || undefined,
        where: `after ${ms} on "${rootName(path)}"`,
      })
      if (!opts) continue
      ctx.imports.add('after')
      const base = `after${pascal(ms)}${pascal(path || 'root')}`
      const decorator = `@after(${delayOf(ctx, ms)}, ${opts})`
      addStep(ctx, base, decorator, t)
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
      const name = actionName(a)
      const decorator = `@${deco}(${refOf(ctx, path)}${region ? `, { in: ${str(region)} }` : ''})`
      addMember(ctx, `action ${name}`, { base: ident(name), suffix: 'Action' }, () => decorator)
    }
  }
}

/** True when an invoke transition has more than one target: `onDone` and `onError` take only that. */
const hasMore = (ts: (string | XStateTransition)[]) =>
  ts.length > 1 ||
  ts
    .map(asTransition)
    .some(t => t.guard || t.reenter || list(t.actions).length || list(t.target).length > 1)

/** The `onDone` and `onError` options of an invoke: the first target of each. */
function invokeOptions(ctx: SourceContext, inv: XStateInvoke, path: string) {
  const opts: string[] = []
  for (const [k, ts] of [
    ['onDone', list<string | XStateTransition>(inv.onDone)],
    ['onError', list<string | XStateTransition>(inv.onError)],
  ] as const) {
    const [t] = ts
    if (!t) continue
    const where = `${k} of "${inv.src}" on "${path}"`
    if (hasMore(ts)) ctx.unsupported.push(`all of ${where} but its first target`)
    const [target] = list(asTransition(t).target)
    if (!target) continue
    const resolved = ctx.resolve(path, target)
    const refused = refusal(ctx, path, [resolved])
    if (refused) ctx.unsupported.push(`${where} ${refused}`)
    else opts.push(`${k}: ${refOf(ctx, resolved)}`)
  }
  return opts
}

function walkInvoke(ctx: SourceContext, n: XStateNode, path: string) {
  for (const inv of list(n.invoke)) {
    ctx.imports.add('invoke')
    const { id, src } = inv
    const targets = invokeOptions(ctx, inv, path)
    // The default id is the name of the method.
    const decorator = (name: string) => {
      const opts = [...(id && id !== name ? [`id: ${str(id)}`] : []), ...targets]
      return `@invoke(${refOf(ctx, path)}${opts.length ? `, { ${opts.join(', ')} }` : ''})`
    }
    addMember(ctx, `actor ${src}`, { base: ident(src), suffix: 'Actor', src }, decorator)
  }
}

function walkActors(ctx: SourceContext, n: XStateNode, path: string) {
  if (path && !isRegion(ctx, path)) {
    walkEntryExit(ctx, n, path)
    walkInvoke(ctx, n, path)
  } else if (n.entry || n.exit || n.invoke)
    ctx.unsupported.push(`${path ? `region "${path}"` : 'root'} entry, exit and invoke`)
  if ((n as { onDone?: unknown }).onDone) ctx.unsupported.push(`onDone of "${rootName(path)}"`)
}

function walk(ctx: SourceContext, n: XStateNode, path: string) {
  walkOn(ctx, n, path)
  walkAlways(ctx, n, path)
  walkAfter(ctx, n, path)
  walkActors(ctx, n, path)
  // The states of a nested parallel state are in no enum.
  if (path && n.type === 'parallel') return
  for (const [k, c] of Object.entries(n.states ?? {}))
    if (c.type !== 'history') walk(ctx, c, joinPath(path, k))
}

/** The body of a method: a comment with its xstate actions. */
const bodyOf = (actions: Iterable<string>) => {
  const names = [...actions]
  return names.length ? `{\n    // xstate actions: ${oneLine(names.join(', '))}\n  }` : '{}'
}

const methodsOf = (ctx: SourceContext) =>
  [...ctx.events].map(
    ([event, decorators]) =>
      `${decorators.join('\n')}\n  ${event}() ${bodyOf(ctx.bodies.get(event) ?? [])}`,
  )

function membersOf(ctx: SourceContext) {
  const taken = new Set([
    ...reserved,
    ...ctx.events.keys(),
    ...ctx.guards,
    ...ctx.delays,
    ...ctx.regions.map(([k]) => k),
  ])
  return [...ctx.members.values()].map(({ base, suffix, decorators, actions, src }) => {
    const name = unique(taken, taken.has(base) ? `${base}${suffix}` : base)
    const method =
      src === undefined
        ? `${name}() ${bodyOf(actions)}`
        : `async ${name}(_signal: AbortSignal) {\n    // TODO: the "${oneLine(src)}" actor\n  }`
    return [...decorators.map(d => d(name)), method].map(line => `  ${line}`).join('\n')
  })
}

const getterOf = (name: string, kind: 'guard' | 'delay') => {
  if (!isIdentifier(name)) return `  // TODO: ${kind} "${oneLine(name)}" is not a getter name`
  const [type, value] = kind === 'guard' ? ['boolean', 'false'] : ['number', '0']
  return `  get ${name}(): ${type} {\n    return ${value} // TODO: the "${name}" ${kind}\n  }`
}

const gettersOf = (ctx: SourceContext) => [
  ...[...ctx.guards].map(g => getterOf(g, 'guard')),
  ...[...ctx.delays].map(d => getterOf(d, 'delay')),
]

function renderClass(ctx: SourceContext) {
  const { name, regions } = ctx
  if (regions.length) ctx.imports.add('region')
  const fields = regions.map(([k, cls]) => `  @region(${cls}) accessor ${k}!: ${cls}`)
  const stateType = regions.length
    ? `{ ${regions.map(([k, cls]) => `${k}: ${cls}`).join('; ')} }`
    : `${name}State`
  const body = [...fields, ...gettersOf(ctx), ...methodsOf(ctx), ...membersOf(ctx)].join('\n\n')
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
  const className = imported.has(name) ? `Imported${pascal(name)}` : ident(name)
  const ctx: SourceContext = {
    name: className,
    resolve: index(json).resolve,
    enums: [],
    exprOf: new Map(),
    historyOf: new Map(),
    unsupported: [],
    regions: [],
    guards: new Set(),
    events: new Map(),
    bodies: new Map(),
    members: new Map(),
    delays: new Set(),
    classes: new Set([...imported, className]),
    imports: new Set(['Machine', 'State']),
  }
  declareRegions(ctx, json)
  walk(ctx, json, '')
  return renderClass(ctx)
}
