// Reads a machine design and gives what the page needs: the chart, the SCXML, the other targets,
// the notes, the reasons, the actions and the problems. It also runs each tour as a check.
import { isFunction, isString } from '@sindresorhus/is'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type TS from 'typescript'
import {
  describeInterface,
  states,
  toGraph,
  toMermaid,
  toSvg,
  type Graph,
  type GraphState,
  type MachineClass,
} from '@switchyard-ts/graph'
import { fromScxml, toDrizzle, toPrisma, toRowCodec, toXState } from '@switchyard-ts/interop'
import { importModule } from '../bundle.js'
import {
  noteKey,
  type Ctx,
  type Design,
  type EventSpec,
  type Note,
  type Screen,
  type Tour,
} from '../design.js'
import { contractModule, contractTypes } from './paths.js'

/** The files of a design. */
export const DESIGN_FILES = ['machine.ts', 'design.ts', 'ui.html'] as const

/** The name that a design imports the contract by. */
export const CONTRACT = '@switchyard-ts/cli/design'

/** A problem that stops a design command. The message says how to correct it. */
export class DesignError extends Error {}

/** The machine as one target format: the source text of one tab on the page. */
export interface DesignTarget {
  id: string
  label: string
  /** What the text is, in one sentence. */
  about: string
  source: string
}

/** The result of one tour, run as a check. */
export interface TourResult {
  name: string
  ok: boolean
  failures: string[]
}

/** What {@link analyzeDesign} reads from a design. */
export interface Analysis {
  title: string
  summary: string
  /** The machine class name. */
  name: string
  links: { label: string; href: string }[]
  status: string
  owner: string
  changelog: { date: string; author: string; change: string }[]
  graph: Graph
  svg: string
  scxml: string
  targets: DesignTarget[]
  notes: Record<string, Note>
  reasons: Record<string, string>
  eventDocs: Record<string, string>
  actions: Record<string, string>
  emits: string[]
  tours: TourResult[]
  /** The number of tour steps that check something. */
  checks: number
  /** The screens of `design.ts`, by state path. Empty when the design has none. */
  screens: Record<string, Screen>
  /** The leaf states, in document order. */
  leaves: string[]
  /** The machine class, for the coverage of a test run. */
  machineClass: MachineClass
  /** The default export of `design.ts`, for the Gherkin export. */
  source: Design<unknown>
  /** Empty when the design is correct. */
  problems: string[]
}

/** Options for {@link analyzeDesign}. */
export interface AnalyzeOptions {
  /** Compile decorators with legacy semantics, as Ember apps do. */
  legacy?: boolean
  /** Type-check `design.ts` and `machine.ts` first. The default is true. */
  typecheck?: boolean
}

interface Docs {
  root?: string
  events: Record<string, string>
  states: Record<string, string>
  emits: Set<string>
  /** The names of the `@always` methods: an eventless transition has no event name. */
  always: Set<string>
}

/** The type errors of a design, as text. Empty when there are none. */
async function typeErrors(dir: string, legacy: boolean): Promise<string> {
  const ts = (await import('typescript')).default
  const program = ts.createProgram([join(dir, 'design.ts'), join(dir, 'machine.ts')], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    experimentalDecorators: legacy,
    useDefineForClassFields: !legacy,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    lib: ['lib.es2022.d.ts', 'lib.esnext.decorators.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    paths: { [CONTRACT]: [contractTypes] },
  })
  return ts.formatDiagnostics(ts.getPreEmitDiagnostics(program), {
    getCanonicalFileName: f => f,
    getCurrentDirectory: () => dir,
    getNewLine: () => '\n',
  })
}

type ValueDoc = [string | undefined, string | undefined]

/** What one pass over `machine.ts` finds. */
interface Scan {
  ts: typeof TS
  src: TS.SourceFile
  docs: Docs
  /** State class → value → [doc, children class]. */
  values: Map<string, Map<string, ValueDoc>>
  classDoc: Map<string, string | undefined>
  regions: Map<string, string>
}

function jsdoc(ts: typeof TS, node: TS.Node): string | undefined {
  const parts = ts
    .getJSDocCommentsAndTags(node)
    .filter(ts.isJSDoc)
    .map(j => ts.getTextOfJSDocComment(j.comment) ?? '')
    .filter(Boolean)
  return parts.length
    ? parts
        .join('\n\n')
        .replace(/\s*\n\s*/g, ' ')
        .trim()
    : undefined
}

/** The `children` class of `Menu.of('open', { children: Child })`, as text. */
function childrenOf(sc: Scan, opts: TS.Expression | undefined): string | undefined {
  const { ts, src } = sc
  if (!opts || !ts.isObjectLiteralExpression(opts)) return undefined
  // The last one, as JavaScript reads an object with a key two times.
  return opts.properties
    .filter(ts.isPropertyAssignment)
    .filter(p => p.name.getText(src) === 'children')
    .at(-1)
    ?.initializer.getText(src)
}

/** The call that is the value of a property, or undefined. */
function initialCall(ts: typeof TS, member: TS.ClassElement): TS.CallExpression | undefined {
  if (!ts.isPropertyDeclaration(member) || !member.initializer) return undefined
  return ts.isCallExpression(member.initializer) ? member.initializer : undefined
}

/** A state value: `static Open = Menu.of('open', { children: Child })`. */
function readValue(sc: Scan, name: string, member: TS.ClassElement): void {
  const { ts } = sc
  const call = initialCall(ts, member)
  if (!call) return
  const first = call.arguments[0]
  const isOf = ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'of'
  if (!isOf || !first || !ts.isStringLiteral(first)) return
  if (!sc.values.has(name)) sc.values.set(name, new Map())
  sc.values.get(name)!.set(first.text, [jsdoc(ts, member), childrenOf(sc, call.arguments[1])])
}

/** The event names of `@transition({ event: 'name' })`. */
function transitionEvents(sc: Scan, arg: TS.Expression): string[] {
  const { ts, src } = sc
  if (!ts.isObjectLiteralExpression(arg)) return []
  const events: string[] = []
  for (const p of arg.properties) {
    if (!ts.isPropertyAssignment(p) || p.name.getText(src) !== 'event') continue
    if (ts.isStringLiteral(p.initializer)) events.push(p.initializer.text)
  }
  return events
}

/** The JSDoc of a `@transition` method is the reason of the events that the decorator names. */
function readTransition(sc: Scan, arg: TS.Expression, member: TS.ClassElement): void {
  const doc = jsdoc(sc.ts, member)
  if (doc) for (const event of transitionEvents(sc, arg)) sc.docs.events[event] = doc
}

function readDecorator(sc: Scan, dec: TS.Decorator, member: TS.ClassElement): void {
  const { ts, src, docs } = sc
  const call = dec.expression
  if (!ts.isCallExpression(call)) return
  const fn = call.expression.getText(src)
  const arg = call.arguments[0]
  const name = member.name?.getText(src)
  // A region: `@region(Save) accessor save!: Save`.
  if (fn === 'region' && name && arg) sc.regions.set(name, arg.getText(src))
  if (fn === 'always' && name) docs.always.add(name)
  if (fn === 'transition' && arg) readTransition(sc, arg, member)
}

/** The docs of one member of the machine class. */
function readMachineMember(sc: Scan, member: TS.ClassElement): void {
  const { ts, src, docs } = sc
  for (const dec of ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : [])
    readDecorator(sc, dec, member)
  if (!ts.isMethodDeclaration(member) && !ts.isGetAccessor(member)) return
  const doc = jsdoc(ts, member)
  if (doc) docs.events[member.name.getText(src)] ??= doc
}

function readClass(sc: Scan, node: TS.ClassDeclaration, name: string): void {
  const { ts, src, docs } = sc
  sc.classDoc.set(name, jsdoc(ts, node))
  const base = node.heritageClauses?.[0]?.types[0]?.expression.getText(src)
  if (base === 'Machine') docs.root = jsdoc(ts, node)
  for (const member of node.members) {
    readValue(sc, name, member)
    if (base === 'Machine') readMachineMember(sc, member)
  }
}

/** An emit: `this.emit(this.saveForm, …)` or `this.emit('saveForm', …)`. */
function readEmit(sc: Scan, node: TS.CallExpression): void {
  const { ts, src, docs } = sc
  if (node.expression.getText(src) !== 'this.emit') return
  const a = node.arguments[0]
  if (a && ts.isPropertyAccessExpression(a)) docs.emits.add(a.name.text)
  if (a && ts.isStringLiteral(a)) docs.emits.add(a.text)
}

function readSource(sc: Scan): void {
  const { ts } = sc
  // `forEachChild` gets `visit` itself: a wrapper costs one more stack frame for each level.
  const visit = (node: TS.Node): void => {
    if (ts.isClassDeclaration(node) && node.name) readClass(sc, node, node.name.text)
    if (ts.isCallExpression(node)) readEmit(sc, node)
    ts.forEachChild(node, visit)
  }
  visit(sc.src)
}

/** The doc of a state path: go through the regions and children; else, a value that one class has. */
function stateDoc(sc: Scan, id: string): string | undefined {
  const byValue = (v: string) => [...sc.values.values()].flatMap(m => (m.has(v) ? [m.get(v)!] : []))
  const parts = id.split('.')
  let cls: string | undefined = sc.regions.get(parts[0]!)
  let doc: string | undefined
  if (cls && parts.length === 1) doc = sc.classDoc.get(cls)
  for (const part of parts.slice(cls ? 1 : 0)) {
    const hit: ValueDoc | undefined = cls
      ? sc.values.get(cls)?.get(part)
      : byValue(part).length === 1
        ? byValue(part)[0]
        : undefined
    doc = hit?.[0]
    cls = hit?.[1]
  }
  return doc
}

/** The JSDoc of the model: the notes of the states and the reasons of the events. */
function readDocs(ts: typeof TS, file: string, all: GraphState[]): Docs {
  const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true)
  const docs: Docs = { events: {}, states: {}, emits: new Set(), always: new Set() }
  const sc: Scan = { ts, src, docs, values: new Map(), classDoc: new Map(), regions: new Map() }
  readSource(sc)
  for (const s of all) {
    const doc = s.id ? stateDoc(sc, s.id) : undefined
    if (doc) docs.states[s.id] = doc
  }
  return docs
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const comment = (s: string) => `<!-- ${s.replace(/--+/g, '–').replace(/\s+/g, ' ').trim()} -->`

const pad = (n: number) => '  '.repeat(n)
const logs = (names: string[], depth: number) =>
  names.map(a => `${pad(depth)}<log label="${esc(a)}"/>`)

/** The `onentry` or `onexit` element of a state, or no lines when it has no actions. */
function actionBlock(tag: string, names: string[], n: number): string[] {
  if (!names.length) return []
  return [`${pad(n)}<${tag}>`, ...logs(names, n + 1), `${pad(n)}</${tag}>`]
}

/** The start tag of a transition, without its last `>`. */
function transitionTag(t: Graph['transitions'][number]): string {
  const attrs = [
    t.event === 'always' ? '' : `event="${esc(t.event)}"`,
    t.guard ? `cond="${esc(t.guard)}"` : '',
    t.target !== undefined ? `target="${esc(t.target || 'root')}" type="internal"` : '',
  ]
  return `<transition ${attrs.filter(Boolean).join(' ')}`
}

/** The lines of one transition, after the comment of its reason. */
function transitionLines(
  t: Graph['transitions'][number],
  reasons: Record<string, string>,
  n: number,
): string[] {
  const reason = reasons[`${t.event}@${t.source}`]
  const acts = logs(t.actions, n + 1)
  return [
    ...(reason ? [`${pad(n)}${comment(reason)}`] : []),
    `${pad(n)}${transitionTag(t)}${acts.length ? '>' : '/>'}`,
    ...(acts.length ? [...acts, `${pad(n)}</transition>`] : []),
  ]
}

/** The notes and the reasons that SCXML shows as comments. */
interface ScxmlText {
  notes: Record<string, Note>
  reasons: Record<string, string>
}

/** The transitions of a graph by source. Throws for a delayed transition or an invoke. */
function transitionsBySource(g: Graph): Map<string, Graph['transitions']> {
  const from = new Map<string, Graph['transitions']>()
  for (const t of g.transitions) {
    if (/^(after |done: |error: )/.test(t.event))
      throw new Error(`${t.event}: delayed transitions and invokes have no SCXML form here`)
    from.set(t.source, [...(from.get(t.source) ?? []), t])
  }
  return from
}

const stateTag = (s: GraphState) =>
  s.type === 'parallel' ? 'parallel' : s.type === 'final' ? 'final' : 'state'

/** The start of the `scxml` element, with no `initial`. */
const scxmlHead = (g: Graph) =>
  `<scxml xmlns="http://www.w3.org/2005/07/scxml" xmlns:sy="https://ember-workbench.dev/switchyard" sy:descriptors="exact" version="1.0" name="${esc(g.name)}"`

/**
 * The machine as SCXML, with each note and reason as a comment. The ids are the chart's state
 * paths; a parallel root is `<parallel id="root">`.
 */
function scxml(g: Graph, title: string, text: ScxmlText): string {
  const { notes, reasons } = text
  const lines: string[] = []
  const from = transitionsBySource(g)
  const body = (s: GraphState, n: number) => {
    if (s.invoke.length)
      throw new Error(`${s.id}: delayed transitions and invokes have no SCXML form here`)
    lines.push(...actionBlock('onentry', s.entry, n), ...actionBlock('onexit', s.exit, n))
    for (const t of from.get(s.id) ?? []) lines.push(...transitionLines(t, reasons, n))
    for (const c of s.children) node(c, n)
  }
  const node = (s: GraphState, n: number) => {
    const note = notes[noteKey(s.id)]
    if (note) lines.push(`${pad(n)}${comment(`${note.title}: ${note.summary}`)}`)
    if (s.type === 'history') {
      lines.push(`${pad(n)}<history id="${esc(s.id)}" type="${s.history ?? 'shallow'}"/>`)
      return
    }
    const tag = stateTag(s)
    const init = s.type === 'compound' && s.initial ? ` initial="${esc(s.initial)}"` : ''
    lines.push(`${pad(n)}<${tag} id="${esc(s.id || 'root')}"${init}>`)
    body(s, n + 1)
    lines.push(`${pad(n)}</${tag}>`)
  }
  lines.push(
    '<?xml version="1.0" encoding="UTF-8"?>',
    comment(`${title}. Written by switchyard design from ${g.name}.`),
  )
  if (g.root.type === 'parallel') {
    lines.push(`${scxmlHead(g)} initial="root">`)
    node(g.root, 1)
  } else {
    lines.push(`${scxmlHead(g)}${g.root.initial ? ` initial="${esc(g.root.initial)}"` : ''}>`)
    body(g.root, 1)
  }
  lines.push('</scxml>')
  return lines.join('\n')
}

/** True for a link that the page can show: http, https, or a path. A path has no scheme. */
export const isSafeLink = (href: string): boolean =>
  /^https?:\/\//i.test(href) || (/^[\w./#?-]/.test(href) && !/^[a-z][a-z0-9+.-]*:/i.test(href))

/** The states and transitions of a graph, as comparable strings. A "root." prefix is dropped. */
function shape(g: Graph): string[] {
  const p = (s: string | undefined) => (s ?? '').replace(/^root\.?/, '')
  return [
    ...states(g)
      .filter(s => p(s.id))
      .map(s => `state ${p(s.id)} ${s.type} ${p(s.initial)}`),
    ...g.transitions.map(t => `${p(t.source)} ${t.event} [${t.guard ?? ''}] -> ${p(t.target)}`),
  ].sort()
}

type Running = Record<string, unknown> & {
  snapshot(): { configuration: string[] }
  on(e: string, f: (x: unknown) => void): void
}

type DesignOf = Design<Record<string, unknown>>
type SpecOf = EventSpec<Record<string, unknown>>

/** What each check of a design reads, and where it writes its problems. */
interface Model {
  d: DesignOf
  cls: MachineClass
  graph: Graph
  all: GraphState[]
  ids: Set<string>
  docs: Docs
  specs: Record<string, SpecOf>
  problems: string[]
}

function assertFiles(dir: string): void {
  for (const name of DESIGN_FILES)
    if (!existsSync(join(dir, name)))
      throw new DesignError(
        `${join(dir, name)} is missing. Run \`switchyard design new\` to start a design.`,
      )
}

/** Reads the files of a design. Throws a {@link DesignError} for a missing file or a type error. */
async function loadDesign(dir: string, legacy: boolean, typecheck: boolean): Promise<DesignOf> {
  assertFiles(dir)
  if (typecheck) {
    const errors = await typeErrors(dir, legacy)
    if (errors) throw new DesignError(`The type check failed.\n${errors.trimEnd()}`)
  }
  const module = await importModule(join(dir, 'design.ts'), {
    legacy,
    alias: { [CONTRACT]: contractModule },
  })
  const d = module['default'] as DesignOf | undefined
  if (!d || !isFunction(d.machine) || !isFunction(d.create))
    throw new DesignError(`${join(dir, 'design.ts')} must export default defineDesign({...}).`)
  return d
}

async function readModel(dir: string, d: DesignOf): Promise<Model> {
  const ts = (await import('typescript')).default
  const cls = d.machine as unknown as MachineClass
  const graph = toGraph(cls, cls.name)
  const all = states(graph)
  return {
    d,
    cls,
    graph,
    all,
    ids: new Set(all.map(s => s.id)),
    docs: readDocs(ts, join(dir, 'machine.ts'), all),
    specs: Object.fromEntries(Object.values(d.events).flatMap(g => Object.entries(g))),
    problems: [],
  }
}

const firstSentence = (t: string) => t.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? t

/** The summary and the body of a note: the design text first, then the JSDoc. */
function noteText(extra: Partial<Note>, doc: string | undefined) {
  const summary = extra.summary ?? (doc && firstSentence(doc))
  return { summary, body: extra.body ?? doc ?? summary }
}

/** The note of one state, or undefined when the design gives it no text. */
function noteOf(m: Model, s: GraphState, key: string): Note | undefined {
  const extra = m.d.notes?.[key] ?? {}
  const { summary, body } = noteText(extra, s.id ? m.docs.states[s.id] : m.docs.root)
  const title = extra.title ?? (s.id ? s.key : m.d.title)
  return summary && body ? { ...extra, title, summary, body } : undefined
}

function buildNotes(m: Model): Record<string, Note> {
  const notes: Record<string, Note> = {}
  for (const s of m.all) {
    const key = noteKey(s.id)
    const note = noteOf(m, s, key)
    if (note) notes[key] = note
    else
      m.problems.push(
        `state "${s.id || 'root'}" has no note: give it JSDoc in machine.ts or notes.${key} in design.ts`,
      )
  }
  for (const key of Object.keys(m.d.notes ?? {}))
    if (!m.all.some(s => noteKey(s.id) === key)) m.problems.push(`notes.${key} names no state`)
  return notes
}

/** The method that documents a transition. An eventless one has the JSDoc of its `@always` method. */
function reasonMethod(m: Model, t: Graph['transitions'][number]): string | undefined {
  return t.event === 'always' ? t.actions.find(a => m.docs.always.has(a)) : t.event
}

const reasonKey = (t: Graph['transitions'][number]) => `${t.event}@${t.source}`

/** The problem of a transition that has no reason. */
function noReason(t: Graph['transitions'][number], method: string | undefined): string {
  return `transition ${t.source} --${t.event}--> ${t.target ?? '(no target)'} has no reason: give ${method ?? 'its @always method'} JSDoc or reasons["${reasonKey(t)}"]`
}

/** The reason of a transition: the text of the design first, then the JSDoc of its method. */
function reasonOf(m: Model, t: Graph['transitions'][number], method: string | undefined) {
  return m.d.reasons?.[reasonKey(t)] ?? (method ? m.docs.events[method] : undefined)
}

function buildReasons(m: Model): Record<string, string> {
  const reasons: Record<string, string> = {}
  for (const t of m.graph.transitions) {
    const method = reasonMethod(m, t)
    const r = reasonOf(m, t, method)
    if (r) reasons[reasonKey(t)] = r
    else m.problems.push(noReason(t, method))
  }
  const keys = new Set(m.graph.transitions.map(reasonKey))
  for (const k of Object.keys(m.d.reasons ?? {}))
    if (!keys.has(k)) m.problems.push(`reasons["${k}"] names no transition`)
  return reasons
}

/** The events of the machine, and those that `events` covers. */
interface Seen {
  machineEvents: Set<string>
  covered: Set<string>
}

/** Checks the events that `via` names, and marks them covered. */
function checkVia(m: Model, name: string, via: string[], seen: Seen): void {
  for (const v of via) {
    if (!seen.machineEvents.has(v))
      m.problems.push(`events.${name}.via names "${v}", which is not an event of the machine`)
    seen.covered.add(v)
  }
}

/** Checks one entry of `events`, and adds the machine events that it covers to `covered`. */
function checkEventSpec(m: Model, [name, spec]: [string, SpecOf], seen: Seen): void {
  const own = seen.machineEvents.has(name)
  if (own) seen.covered.add(name)
  else if (!spec.via && !spec.call)
    m.problems.push(
      `events.${name} is not an event of the machine: give it via (a plain method) or call`,
    )
  checkVia(m, name, spec.via ?? [], seen)
  const proto = m.cls.prototype as Record<string, unknown>
  if (!spec.call && !own && !isFunction(proto[name]))
    m.problems.push(`events.${name}: the machine has no method ${name}`)
}

function checkEvents(m: Model): void {
  const machineEvents = new Set(describeInterface(m.cls).events.map(e => e.name))
  const covered = new Set<string>()
  for (const entry of Object.entries(m.specs)) checkEventSpec(m, entry, { machineEvents, covered })
  for (const e of machineEvents)
    if (!covered.has(e)) m.problems.push(`event ${e} is in no events group (and no via names it)`)
}

/** The names that `actions` must give a line for. */
function namedActions(m: Model): Set<string> {
  const named = new Set<string>(m.docs.emits)
  for (const s of m.all) for (const a of [...s.entry, ...s.exit]) named.add(a)
  // The method of a transition is not a named action: its JSDoc is the reason.
  for (const t of m.graph.transitions)
    for (const a of t.actions)
      if (a !== t.event && !(t.event === 'always' && m.docs.always.has(a))) named.add(a)
  return named
}

function checkActions(m: Model): void {
  const named = namedActions(m)
  for (const a of named) if (!m.d.actions[a]) m.problems.push(`action ${a} has no line in actions`)
  for (const a of Object.keys(m.d.actions))
    if (!named.has(a)) m.problems.push(`actions.${a} is not an emit or an action of the machine`)
}

/** The values of an attribute of the markup, for each element that has it. */
function attrValues(ui: string, name: string): string[] {
  const re = new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`, 'g')
  return [...ui.matchAll(re)].map(x => x[1] ?? x[2]!)
}

function isJsonArray(json: string): boolean {
  try {
    return Array.isArray(JSON.parse(json.replaceAll('&quot;', '"')))
  } catch {
    return false
  }
}

function checkDataOn(m: Model, on: string): void {
  for (const pair of on.split(/\s+/).filter(Boolean)) {
    const ev = pair.split(':')[1]
    if (!ev || !m.specs[ev])
      m.problems.push(
        `ui.html: data-on="${on}": "${pair}" must be domEvent:event, with an event in design.ts`,
      )
  }
}

function checkDataWhen(m: Model, attr: string, list: string): void {
  for (const p of list.split(/[\s|]+/).filter(Boolean))
    if (!m.ids.has(p)) m.problems.push(`ui.html: ${attr}="${list}": "${p}" is not a state path`)
}

/** Checks the attributes of `ui.html` that name an event, a state, an input or a watch value. */
function checkUiAttrs(m: Model, ui: string): void {
  for (const json of attrValues(ui, 'data-args'))
    if (!isJsonArray(json)) m.problems.push(`ui.html: data-args='${json}' must be a JSON array`)
  for (const ev of attrValues(ui, 'data-send'))
    if (!m.specs[ev]) m.problems.push(`ui.html: data-send="${ev}" names no event in design.ts`)
  for (const on of attrValues(ui, 'data-on')) checkDataOn(m, on)
  for (const attr of ['data-when', 'data-when-not'])
    for (const list of attrValues(ui, attr)) checkDataWhen(m, attr, list)
  checkUiNames(m, ui)
}

/** Checks the attributes of `ui.html` that name an input or a watch value. */
function checkUiNames(m: Model, ui: string): void {
  const inputs = m.d.inputs ?? {}
  for (const inp of attrValues(ui, 'data-input'))
    if (!inputs[inp]) m.problems.push(`ui.html: data-input="${inp}" names no input`)
  for (const w of attrValues(ui, 'data-text'))
    if (!m.d.watch?.[w]) m.problems.push(`ui.html: data-text="${w}" names no watch value`)
}

/** Checks the inputs, the keys and the form of `ui.html` as a whole. */
function checkInputs(m: Model): void {
  const inputs = m.d.inputs ?? {}
  for (const name of Object.keys(inputs))
    if (!/^[A-Za-z_$][\w$]*$/.test(name))
      m.problems.push(`inputs: ${JSON.stringify(name)} must be an identifier`)
  for (const [name, spec] of Object.entries(inputs))
    if (spec.sends && !m.specs[spec.sends])
      m.problems.push(`inputs.${name}.sends names no event in design.ts`)
}

function checkKeys(m: Model): void {
  for (const [key, ev] of Object.entries(m.d.keys ?? {}))
    if (!m.specs[ev]) m.problems.push(`keys.${key} names no event in design.ts`)
}

function checkUiShape(m: Model, ui: string): void {
  checkInputs(m)
  checkKeys(m)
  if (!/data-send=|data-on=/.test(ui) && !m.d.setup)
    m.problems.push('ui.html sends no events: use data-send or data-on, or a setup script')
  if (/<script[\s>]/i.test(ui))
    m.problems.push('ui.html has a script: put page code in setup and draw in design.ts')
}

function checkUi(m: Model, dir: string): void {
  const ui = readFileSync(join(dir, 'ui.html'), 'utf8')
  checkUiAttrs(m, ui)
  checkUiShape(m, ui)
}

function checkLinks(m: Model): void {
  for (const link of m.d.links ?? [])
    if (!isSafeLink(link.href))
      m.problems.push(
        `links: ${JSON.stringify(link.href)} must be an http(s) URL or a relative path (docs/spec.md, ../spec.md, /spec, #part)`,
      )
}

function checkChangelog(m: Model): void {
  if (!m.d.changelog?.length) m.problems.push('changelog is empty: add a row for the first draft')
  for (const row of m.d.changelog ?? [])
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !row.author || !row.change)
      m.problems.push(
        `changelog row ${JSON.stringify(row)} needs a YYYY-MM-DD date, an author and a change`,
      )
}

function checkHeader(m: Model): void {
  const { d, problems } = m
  checkLinks(m)
  if (!d.owner?.trim()) problems.push('owner is empty: say who owns the design')
  checkChangelog(m)
  if (d.status && !['Draft', 'In review', 'Approved'].includes(d.status))
    problems.push(`status "${d.status}" must be Draft, In review or Approved`)
}

/** What is wrong with the ref of a screen, or undefined when it is a page that the design can show. */
function refProblem(dir: string, ref: string): string | undefined {
  if (/^https:\/\//i.test(ref)) return undefined
  if (!isSafeLink(ref) || ref.startsWith('/'))
    return `${JSON.stringify(ref)} must be a relative path or an https URL`
  const file = ref.replace(/[#?].*$/, '')
  return existsSync(join(dir, file)) ? undefined : `${file} is not a file`
}

/** Checks one screen of `design.ts`. */
function checkScreen(m: Model, dir: string, [state, screen]: [string, Screen]): void {
  const at = `screens[${JSON.stringify(state)}]`
  if (!m.ids.has(state)) m.problems.push(`${at} names no state`)
  if (!isString(screen)) {
    if (!screen.why?.trim()) m.problems.push(`${at}: ui: false needs a reason in why`)
    return
  }
  const problem = refProblem(dir, screen)
  if (problem) m.problems.push(`${at}: ${problem}`)
}

function checkScreens(m: Model, dir: string, leaves: string[]): void {
  const screens = m.d.screens
  if (!screens) return
  for (const leaf of leaves)
    if (!screens[leaf])
      m.problems.push(
        `screens: state "${leaf}" has no screen: give a design ref, or { ui: false, why }`,
      )
  for (const entry of Object.entries(screens)) checkScreen(m, dir, entry)
}

/** The problem of an SCXML round trip, or undefined when the document reads back the same. */
function roundTripProblem(graph: Graph, xml: string): string | undefined {
  // The conds and logs are names only; stubs let fromScxml read the document back.
  const guards = Object.fromEntries(
    graph.transitions.filter(t => t.guard).map(t => [t.guard!, () => true]),
  )
  const back = shape(toGraph(fromScxml(xml, { guards }), graph.name))
  const want = shape(graph)
  const lost = want.filter(x => !back.includes(x))
  const extra = back.filter(x => !want.includes(x))
  if (!lost.length && !extra.length) return undefined
  return `SCXML round trip differs: missing ${JSON.stringify(lost.slice(0, 5))}, extra ${JSON.stringify(extra.slice(0, 5))}`
}

function buildScxml(
  m: Model,
  notes: Record<string, Note>,
  reasons: Record<string, string>,
): string {
  let xml = ''
  try {
    xml = scxml(m.graph, m.d.title, { notes, reasons })
    const problem = roundTripProblem(m.graph, xml)
    if (problem) m.problems.push(problem)
  } catch (e) {
    m.problems.push(`SCXML: ${(e as Error).message}`)
  }
  return xml
}

/** One target: the text that `make` gives, or a comment that says why the machine has none. */
function makeTarget(info: Omit<DesignTarget, 'source'>, make: () => string): DesignTarget {
  try {
    return { ...info, source: make().trimEnd() }
  } catch (e) {
    // A target cannot hold each machine (a row has no column for a history state, for example).
    const source = `// This machine has no ${info.label} form.\n// ${(e as Error).message}`
    return { ...info, source }
  }
}

function buildTargets(m: Model, dir: string): DesignTarget[] {
  const { cls, graph } = m
  // A table of orders, not of order machines.
  const record = cls.name.replace(/Machine$/, '') || cls.name
  const target = (id: string, label: string, about: string, make: () => string) =>
    makeTarget({ id, label, about }, make)
  return [
    target('class', 'Class', 'The Switchyard model: the source of each other view.', () =>
      readFileSync(join(dir, 'machine.ts'), 'utf8'),
    ),
    target('xstate', 'xstate', 'xstate v5 JSON, from toXState. Stately Studio reads it.', () =>
      JSON.stringify(toXState(cls, cls.name), null, 2),
    ),
    target('mermaid', 'Mermaid', 'A Mermaid state diagram, from toMermaid.', () =>
      toMermaid(graph),
    ),
    target('drizzle', 'Drizzle', 'A Drizzle table with one state column for each region.', () =>
      toDrizzle(cls, { name: record }),
    ),
    target('prisma', 'Prisma', 'A Prisma model with one state column for each region.', () =>
      toPrisma(cls, { name: record }),
    ),
    target(
      'server',
      'Server',
      'Server code that saves the machine to a row and restores it from one.',
      () => toRowCodec(cls, { name: record }),
    ),
  ]
}

/** A running tour: the machine, the inputs and the emits since the last step. */
interface Session {
  machine: Running
  input: Record<string, boolean | string>
  emitted: string[]
  call(ev: string, args?: unknown[]): void
}

function startSession(m: Model): Session {
  const input = Object.fromEntries(Object.entries(m.d.inputs ?? {}).map(([k, v]) => [k, v.value]))
  const machine = m.d.create(input) as Running
  const session: Session = { machine, input, emitted: [], call }
  for (const a of m.docs.emits) machine.on(a, () => session.emitted.push(a))
  function call(ev: string, args?: unknown[]): void {
    const spec = m.specs[ev]
    if (!spec) throw new Error(`no event ${ev} in design.ts`)
    const a = args ?? (isFunction(spec.args) ? spec.args(ctx) : (spec.args ?? []))
    if (spec.call) spec.call(ctx, ...a)
    else (machine[ev] as (...x: unknown[]) => void)(...a)
  }
  const ctx: Ctx<Record<string, unknown>> = {
    machine,
    input,
    root: undefined as unknown as HTMLElement,
    store: {},
    send: (ev, ...args) => call(ev, args),
    render: () => {},
  }
  return session
}

/** Each state path that the machine is in, with the paths of its parents. */
function activePaths(machine: Running): Set<string> {
  return new Set(
    machine
      .snapshot()
      .configuration.flatMap(leaf =>
        leaf.split('.').map((_, j, ps) => ps.slice(0, j + 1).join('.')),
      ),
  )
}

/** The failure of one `expect` pair of a step, or undefined when the machine is in the state. */
function expectFailure(
  m: Model,
  { at, step, on }: { at: string; step: Tour['steps'][number]; on: Set<string> },
  [region, value]: [string, string],
): string | undefined {
  const path = region ? `${region}.${value}` : value
  if (!m.ids.has(path)) return `${at}: expect names no state "${path}"`
  if (on.has(path)) return undefined
  const now = [...on].filter(
    p => p.startsWith(region ? `${region}.` : '') && p.split('.').length === path.split('.').length,
  )
  return `${at} (${step.send ?? 'no event'}): expected ${path}, but ${region || 'the machine'} is in ${now.join(', ') || 'nothing'}`
}

/** The failure of a step whose `args` read the page, which the check does not have. */
function pageArgsFailure(m: Model, step: Tour['steps'][number], at: string): string | undefined {
  // `args` that read the page give other values here, or throw.
  if (step.send && !step.args && isFunction(m.specs[step.send]?.args))
    return `${at} sends ${step.send}, whose args read the page: give the step its own args`
  return undefined
}

/** Sends the event of a step. Returns the failure when the send throws. */
function sendStep(s: Session, step: Tour['steps'][number], at: string): string | undefined {
  try {
    if (step.send) s.call(step.send, step.args)
    return undefined
  } catch (e) {
    return `${at} (${step.send}): ${(e as Error).message}`
  }
}

/** The failures of the `expect` and `emits` checks of a step. */
function checkStep(m: Model, s: Session, step: Tour['steps'][number] & { at: string }): string[] {
  const { at } = step
  const on = activePaths(s.machine)
  const failures = Object.entries(step.expect ?? {}).map(pair =>
    expectFailure(m, { at, step, on }, pair),
  )
  for (const e of step.emits ?? [])
    if (!s.emitted.includes(e))
      failures.push(
        `${at} (${step.send}): expected emit ${e}, got ${s.emitted.join(', ') || 'none'}`,
      )
  return failures.filter((f): f is string => f !== undefined)
}

function runTour(m: Model, tour: Tour): string[] {
  const session = startSession(m)
  const failures: string[] = []
  tour.steps.forEach((step, i) => {
    const at = `step ${i + 1}`
    session.emitted = []
    Object.assign(session.input, step.input ?? {})
    const pageArgs = pageArgsFailure(m, step, at)
    if (pageArgs) failures.push(pageArgs)
    const thrown = sendStep(session, step, at)
    if (thrown) failures.push(thrown)
    else failures.push(...checkStep(m, session, { ...step, at }))
  })
  return failures
}

function runTours(m: Model): TourResult[] {
  const results: TourResult[] = []
  // Switchyard warns on each event that no transition handles; a tour sends such events on purpose.
  const warn = console.warn
  console.warn = () => {}
  try {
    for (const tour of m.d.tours ?? []) {
      let failures: string[]
      try {
        failures = runTour(m, tour)
      } catch (e) {
        failures = [(e as Error).message]
      }
      results.push({ name: tour.name, ok: !failures.length, failures })
      for (const f of failures) m.problems.push(`tour "${tour.name}": ${f}`)
    }
  } finally {
    console.warn = warn
  }
  return results
}

/** What the checks of a design built. */
interface Parts {
  notes: Record<string, Note>
  reasons: Record<string, string>
  xml: string
  targets: DesignTarget[]
  tours: TourResult[]
  leaves: string[]
}

/** The fields of the analysis that the design gives as they are. */
function designFields(d: DesignOf) {
  return {
    title: d.title,
    summary: d.summary,
    links: d.links ?? [],
    status: d.status ?? 'Draft',
    owner: d.owner ?? '',
    changelog: d.changelog ?? [],
    actions: d.actions,
    screens: d.screens ?? {},
    source: d as Design<unknown>,
  }
}

function assemble(m: Model, parts: Parts, svg: string): Analysis {
  const { d } = m
  return {
    ...designFields(d),
    name: m.graph.name,
    graph: m.graph,
    svg,
    scxml: parts.xml,
    targets: parts.targets,
    notes: parts.notes,
    reasons: parts.reasons,
    eventDocs: m.docs.events,
    emits: [...m.docs.emits],
    tours: parts.tours,
    checks: (d.tours ?? []).reduce(
      (n, t) => n + t.steps.filter(s => s.expect || s.emits).length,
      0,
    ),
    leaves: parts.leaves,
    machineClass: m.cls,
    problems: m.problems,
  }
}

/**
 * Type-checks and reads the design in `dir`. Problems with the design are in `problems`; a
 * missing file or a type error throws a {@link DesignError}.
 */
export async function analyzeDesign(
  dir: string,
  { legacy = false, typecheck = true }: AnalyzeOptions = {},
): Promise<Analysis> {
  dir = resolve(dir)
  const d = await loadDesign(dir, legacy, typecheck)
  const m = await readModel(dir, d)
  const notes = buildNotes(m)
  const reasons = buildReasons(m)
  checkEvents(m)
  checkActions(m)
  checkUi(m, dir)
  checkHeader(m)
  const leaves = m.all
    .filter(s => s.id && !s.children.length && s.type !== 'history')
    .map(s => s.id)
  checkScreens(m, dir, leaves)
  const xml = buildScxml(m, notes, reasons)
  const targets = buildTargets(m, dir)
  const tours = runTours(m)
  if (!(d.tours ?? []).some(t => t.steps.some(s => s.expect)))
    m.problems.push('no tour has an expect step: write at least one tour that checks the machine')
  const parts = { notes, reasons, xml, targets, tours, leaves }
  return assemble(m, parts, await toSvg(m.graph, { direction: 'RIGHT' }))
}
