// W3C SCXML (https://www.w3.org/TR/scxml/), structure and the executable content that needs no
// datamodel: <raise>, <send> without a delay, and <log> (which names an action). Anything that
// needs a datamodel is refused rather than dropped.
import { isFunction } from '@sindresorhus/is'
import { XMLParser } from 'fast-xml-parser'
import type {
  Action,
  Guard,
  MachineConfig,
  StateConfig,
  TransitionConfig,
} from '@switchyard-ts/core'
import { joinPath, targetField } from './xstate.js'

const SCXML_NS = 'http://www.w3.org/2005/07/scxml'
const SY_NS = 'https://ember-workbench.dev/switchyard'

type MachineClass = (abstract new (...args: never[]) => unknown) & { toConfig(): MachineConfig }

/** The guards and actions {@link fromScxml} puts in place of the document's conditions and logs. */
export interface ScxmlImplementations {
  /** By `cond` text. */
  guards?: Record<string, Guard>
  /** By `<log label>` (or `expr`). A missing one is a no-op named after the label. */
  actions?: Record<string, Action>
}

type XmlNode = Record<string, unknown>
const tagOf = (n: XmlNode) => Object.keys(n).find(k => k !== ':@' && !k.startsWith('?'))
const attrsOf = (n: XmlNode) => (n[':@'] ?? {}) as Record<string, string>
const childrenOf = (n: XmlNode) =>
  ((n[tagOf(n)!] ?? []) as XmlNode[]).filter(c => {
    const t = tagOf(c)
    return t && !t.startsWith('#')
  })

const STATES = new Set(['state', 'parallel', 'final', 'history'])
const named = <F extends (...args: never[]) => unknown>(fn: F, name: string): F =>
  Object.defineProperty(fn, 'name', { value: name })

interface Doc {
  /** Each state id with its dotted path. */
  pathOf: Map<string, string>
  ids: WeakMap<XmlNode, string>
  exact: boolean
  implementations: ScxmlImplementations
}

const isExact = (root: XmlNode) =>
  Object.entries(attrsOf(root)).some(
    ([k, v]) =>
      k.endsWith(':descriptors') &&
      v === 'exact' &&
      attrsOf(root)[`xmlns:${k.split(':')[0]}`] === SY_NS,
  )

const stateChildren = (n: XmlNode) => childrenOf(n).filter(c => STATES.has(tagOf(c)!))
const lastKey = (path: string) => path.split('.').pop()!
const idsOf = (list: string | undefined) => (list ?? '').split(/\s+/).filter(Boolean)

/** Pass 1: every state's path, so targets can point forward. */
function indexStates(root: XmlNode): Pick<Doc, 'pathOf' | 'ids'> {
  const pathOf = new Map<string, string>()
  const ids = new WeakMap<XmlNode, string>()
  let anonymous = 0
  const assign = (n: XmlNode, parentId: string, parentPath: string) => {
    for (const c of stateChildren(n)) {
      const id = attrsOf(c)['id'] ?? `_anonymous${++anonymous}`
      const key = parentId && id.startsWith(`${parentId}.`) ? id.slice(parentId.length + 1) : id
      if (key.includes('.'))
        throw new Error(`State id "${id}" contains "." outside its parent's id prefix`)
      const path = joinPath(parentPath, key)
      ids.set(c, id)
      pathOf.set(id, path)
      assign(c, id, path)
    }
  }
  assign(root, '', '')
  return { pathOf, ids }
}

const targetsOf = (doc: Doc, list: string | undefined) =>
  idsOf(list).map(id => {
    const p = doc.pathOf.get(id)
    if (p === undefined) throw new Error(`Transition target "${id}" names no state`)
    return p
  })

const descriptorOf = (doc: Doc, event: string) =>
  idsOf(event)
    .map(t =>
      doc.exact || t === '*' || t.endsWith('.*')
        ? t
        : `${t.replace(/\.$/, '')} ${t.replace(/\.$/, '')}.*`,
    )
    .join(' ')

const isPlainSend = (tag: string, a: Record<string, string>) =>
  tag === 'send' && a['event'] && !a['delay'] && !a['delayexpr'] && !a['target']

function actionOf(doc: Doc, c: XmlNode): Action {
  const tag = tagOf(c)!
  const a = attrsOf(c)
  if (tag === 'raise')
    return named((_e, api) => api.raise({ type: a['event']! }), `raise ${a['event']}`)
  if (isPlainSend(tag, a))
    return named((_e, api) => api.send({ type: a['event']! }), `send ${a['event']}`)
  if (tag === 'log') {
    const name = a['label'] ?? a['expr'] ?? 'log'
    return doc.implementations.actions?.[name] ?? named(() => {}, name)
  }
  throw new Error(`<${tag}> is not supported (it needs a datamodel or a delayed send)`)
}

const executableOf = (doc: Doc, n: XmlNode): Action[] => childrenOf(n).map(c => actionOf(doc, c))

function guardOf(doc: Doc, cond: string | undefined): Guard | undefined {
  if (!cond) return undefined
  const fn = doc.implementations.guards?.[cond]
  if (!fn) throw new Error(`cond "${cond}" has no implementation`)
  return named((e => fn(e)) as Guard, cond)
}

function transitionOf(doc: Doc, t: XmlNode): [string | undefined, TransitionConfig] {
  const a = attrsOf(t)
  const targets = targetsOf(doc, a['target'])
  const guard = guardOf(doc, a['cond'])
  const actions = executableOf(doc, t)
  return [
    a['event'] ? descriptorOf(doc, a['event']) : undefined,
    {
      ...targetField(targets),
      ...(guard ? { guard } : {}),
      ...(actions.length ? { actions } : {}),
      // SCXML's default type is external: a descendant target re-enters the source.
      ...(targets.length && a['type'] !== 'internal' ? { reenter: true } : {}),
    },
  ]
}

function firstChildKey(doc: Doc, at: { node: XmlNode; list: string | undefined; where: string }) {
  const { node: n, list, where } = at
  if (!list) return undefined
  const parts = list.split(/\s+/)
  const child = stateChildren(n).find(c => doc.ids.get(c) === parts[0])
  if (parts.length > 1 || !child)
    throw new Error(`${where}: an initial state must be one direct child (got "${list}")`)
  return lastKey(doc.pathOf.get(doc.ids.get(child)!)!)
}

function historyState(doc: Doc, n: XmlNode): StateConfig {
  const out: StateConfig = { type: 'history' }
  out.history = attrsOf(n)['type'] === 'deep' ? 'deep' : 'shallow'
  const t = childrenOf(n).find(c => tagOf(c) === 'transition')
  const targets = t ? targetsOf(doc, attrsOf(t)['target']) : []
  if (targets.length > 1) throw new Error('A history default with several targets is not supported')
  if (targets[0]) out.target = targets[0]
  return out
}

/** What `buildState` collects from the children of one state. */
interface Parts {
  node: XmlNode
  out: StateConfig
  states: Record<string, StateConfig>
  initial: string | undefined
}

function addTransition(doc: Doc, parts: Parts, c: XmlNode) {
  const [event, t] = transitionOf(doc, c)
  const { out } = parts
  if (event === undefined) {
    ;(out.always ??= []).push(t)
    return
  }
  const on = (out.on ??= {})
  on[event] = [...[on[event] ?? []].flat(), t]
}

function addInitial(doc: Doc, parts: Parts, c: XmlNode): void {
  const n = parts.node
  const t = childrenOf(c).find(x => tagOf(x) === 'transition')
  if (t && childrenOf(t).length) throw new Error('Executable content in <initial> is not supported')
  parts.initial = firstChildKey(doc, {
    node: n,
    list: t && attrsOf(t)['target'],
    where: `<initial> of "${doc.ids.get(n)}"`,
  })
}

type ChildHandler = (doc: Doc, parts: Parts, c: XmlNode) => void
const addActions = (key: 'entry' | 'exit'): ChildHandler => {
  return (doc, { out }, c) => void (out[key] ??= []).push(...executableOf(doc, c))
}
const CHILD_HANDLERS = new Map<string, ChildHandler>([
  ['transition', (doc, parts, c) => addTransition(doc, parts, c)],
  ['onentry', addActions('entry')],
  ['onexit', addActions('exit')],
  ['initial', addInitial],
])

function addChild(doc: Doc, parts: Parts, c: XmlNode) {
  const ctag = tagOf(c)!
  if (STATES.has(ctag)) {
    parts.states[lastKey(doc.pathOf.get(doc.ids.get(c)!)!)] = buildState(doc, c)
    return
  }
  const handler = CHILD_HANDLERS.get(ctag)
  if (!handler) throw new Error(`<${ctag}> is not supported`)
  handler(doc, parts, c)
}

function buildState(doc: Doc, n: XmlNode): StateConfig {
  const tag = tagOf(n)!
  if (tag === 'history') return historyState(doc, n)
  const out: StateConfig = {}
  if (tag === 'parallel' || tag === 'final') out.type = tag
  const initial = firstChildKey(doc, {
    node: n,
    list: attrsOf(n)['initial'],
    where: `<${tag} id="${doc.ids.get(n) ?? ''}">`,
  })
  const parts: Parts = { node: n, out, states: {}, initial }
  for (const c of childrenOf(n)) addChild(doc, parts, c)
  if (Object.keys(parts.states).length) out.states = parts.states
  if (parts.initial) out.initial = parts.initial
  return out
}

/**
 * An SCXML document as an interpreter config. Event descriptors keep SCXML's prefix matching
 * (`foo` also matches `foo.bar`), unless the document was written by `toScxml`, which marks
 * them exact.
 */
export function fromScxml(xml: string, implementations: ScxmlImplementations = {}): MachineConfig {
  const parsed = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '',
    parseAttributeValue: false,
    trimValues: true,
  }).parse(xml) as XmlNode[]
  const root = parsed.find(n => tagOf(n) === 'scxml')
  if (!root) throw new Error('Not an SCXML document: no <scxml> element')
  const doc: Doc = { ...indexStates(root), exact: isExact(root), implementations }
  return buildState(doc, root)
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The output lines, and the config of each state that was written (for history defaults). */
interface Writer {
  lines: string[]
  parentCfg: Map<string, StateConfig>
}

const pad = (d: number) => '  '.repeat(d)
const idOf = (path: string) => path.replace(/\$/g, '_')

const logsOf = (actions: Action[] | undefined, depth: number) =>
  (actions ?? []).map(a => `${pad(depth)}<log label="${esc(a.name)}"/>`)

function condOf(guard: Guard | undefined): string {
  if (!guard) return ''
  if (!guard.name) throw new Error('An unnamed guard cannot be written as a cond')
  return `cond="${esc(guard.name)}"`
}

function transitionAttrs(event: string | undefined, t: TransitionConfig): string[] {
  const targets = [t.target ?? []].flat()
  return [
    event !== undefined ? `event="${esc(event)}"` : '',
    condOf(t.guard),
    targets.length ? `target="${esc(targets.map(idOf).join(' '))}"` : '',
    targets.length && !t.reenter ? 'type="internal"' : '',
  ].filter(Boolean)
}

function writeTransition(w: Writer, event: string | undefined, t: TransitionConfig, depth: number) {
  const attrs = transitionAttrs(event, t)
  const body = logsOf(t.actions, depth + 1)
  w.lines.push(
    body.length
      ? `${pad(depth)}<transition ${attrs.join(' ')}>\n${body.join('\n')}\n${pad(depth)}</transition>`
      : `${pad(depth)}<transition ${attrs.join(' ')}/>`,
  )
}

function writeTransitions(w: Writer, cfg: StateConfig, depth: number) {
  for (const [event, ts] of Object.entries(cfg.on ?? {}))
    for (const t of [ts].flat()) writeTransition(w, event, t, depth)
  for (const t of cfg.always ?? []) writeTransition(w, undefined, t, depth)
}

const initialOf = (cfg: StateConfig) => {
  const keys = Object.keys(cfg.states ?? {})
  return cfg.initial ?? keys.find(k => cfg.states![k]!.type !== 'history')
}

function writeHistory(w: Writer, cfg: StateConfig, path: string, depth: number) {
  const parent = path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : ''
  const initial = initialOf(w.parentCfg.get(parent)!)
  const fallback = cfg.target ?? (parent ? `${parent}.${initial}` : `${initial}`)
  w.lines.push(
    `${pad(depth)}<history id="${esc(idOf(path))}" type="${cfg.history ?? 'shallow'}">`,
    `${pad(depth + 1)}<transition target="${esc(idOf(fallback))}"/>`,
    `${pad(depth)}</history>`,
  )
}

const tagOfState = (cfg: StateConfig) =>
  cfg.type === 'parallel' ? 'parallel' : cfg.type === 'final' ? 'final' : 'state'

/** The start tag of a state, without its last `>`. */
function startTag(cfg: StateConfig, path: string, depth: number) {
  const tag = tagOfState(cfg)
  const initial = tag === 'state' ? initialOf(cfg) : undefined
  const attrs = [
    `id="${esc(idOf(path))}"`,
    initial ? `initial="${esc(idOf(`${path}.${initial}`))}"` : '',
  ]
  return `${pad(depth)}<${tag} ${attrs.filter(Boolean).join(' ')}`
}

function writeBlock(w: Writer, tag: string, actions: Action[] | undefined, depth: number) {
  if (!actions?.length) return
  w.lines.push(`${pad(depth)}<${tag}>`, ...logsOf(actions, depth + 1), `${pad(depth)}</${tag}>`)
}

/** Writes what a state has before its child states. */
function writeOwn(w: Writer, cfg: StateConfig, path: string, depth: number) {
  w.parentCfg.set(path, cfg)
  writeBlock(w, 'onentry', cfg.entry, depth)
  writeBlock(w, 'onexit', cfg.exit, depth)
  writeTransitions(w, cfg, depth)
}

function checkState(cfg: StateConfig, path: string) {
  if (/\s/.test(path))
    throw new Error(`State "${path}" has a space, and an SCXML id cannot have one`)
  if (cfg.after) throw new Error(`"${path}": after needs a delayed <send> and a datamodel`)
  if (cfg.invoke) throw new Error(`"${path}": invoke is not supported`)
}

function writeNode(w: Writer, cfg: StateConfig, path: string, depth: number) {
  checkState(cfg, path)
  if (cfg.type === 'history') return writeHistory(w, cfg, path, depth)
  const open = startTag(cfg, path, depth)
  const at = w.lines.push(`${open}>`)
  writeOwn(w, cfg, path, depth + 1)
  // The loop is here, not in a helper: each level of the config costs one stack frame.
  for (const [k, c] of Object.entries(cfg.states ?? {}))
    writeNode(w, c, joinPath(path, k), depth + 1)
  if (w.lines.length === at) w.lines[at - 1] = `${open}/>`
  else w.lines.push(`${pad(depth)}</${tagOfState(cfg)}>`)
}

function checkRoot(config: MachineConfig) {
  if (config.type === 'parallel')
    throw new Error('A parallel root has no SCXML form; wrap it in a <parallel> state')
  if (config.entry?.length || config.exit?.length || config.after || config.invoke)
    throw new Error('Root entry, exit, after and invoke have no SCXML form')
}

function rootTag(title: string | undefined, initial: string | undefined): string {
  const attrs = [
    `xmlns="${SCXML_NS}" xmlns:sy="${SY_NS}" sy:descriptors="exact" version="1.0"`,
    title === undefined ? '' : `name="${esc(title)}"`,
    initial ? `initial="${esc(idOf(initial))}"` : '',
  ]
  return `<scxml ${attrs.filter(Boolean).join(' ')}>`
}

/**
 * A machine as an SCXML document. Ids are state paths; actions become `<log label="name"/>`
 * and guards `cond="name"`, so `fromScxml` with the same implementations restores them.
 * Delayed transitions and invokes need a datamodel to express, and are refused.
 */
export function toScxml(input: MachineClass | MachineConfig, name?: string): string {
  const isClass = isFunction(input)
  const config = isClass ? input.toConfig() : input
  checkRoot(config)
  const w: Writer = { lines: [], parentCfg: new Map([['', config]]) }
  const title = isClass ? (name ?? input.name) : name || undefined
  w.lines.push(rootTag(title, initialOf(config)))
  writeTransitions(w, config, 1)
  for (const [k, c] of Object.entries(config.states ?? {})) writeNode(w, c, k, 1)
  w.lines.push('</scxml>')
  return `<?xml version="1.0" encoding="UTF-8"?>\n${w.lines.join('\n')}\n`
}
