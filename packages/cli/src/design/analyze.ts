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
import { noteKey, type Ctx, type Design, type Note, type Screen, type Tour } from '../design.js'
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

/** The JSDoc of the model: the notes of the states and the reasons of the events. */
function readDocs(ts: typeof TS, file: string, all: GraphState[]): Docs {
  const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true)
  const docs: Docs = { events: {}, states: {}, emits: new Set(), always: new Set() }
  /** State class → value → [doc, children class]. */
  const values = new Map<string, Map<string, [string | undefined, string | undefined]>>()
  const classDoc = new Map<string, string | undefined>()
  const regions = new Map<string, string>()

  const jsdoc = (node: TS.Node): string | undefined => {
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

  const visit = (node: TS.Node): void => {
    if (ts.isClassDeclaration(node) && node.name) {
      const name = node.name.text
      classDoc.set(name, jsdoc(node))
      const base = node.heritageClauses?.[0]?.types[0]?.expression.getText(src)
      if (base === 'Machine') docs.root = jsdoc(node)
      for (const member of node.members) {
        // A state value: `static Open = Menu.of('open', { children: Child })`.
        if (
          ts.isPropertyDeclaration(member) &&
          member.initializer &&
          ts.isCallExpression(member.initializer)
        ) {
          const call = member.initializer
          const first = call.arguments[0]
          if (
            ts.isPropertyAccessExpression(call.expression) &&
            call.expression.name.text === 'of' &&
            first &&
            ts.isStringLiteral(first)
          ) {
            let children: string | undefined
            const opts = call.arguments[1]
            if (opts && ts.isObjectLiteralExpression(opts))
              for (const p of opts.properties)
                if (ts.isPropertyAssignment(p) && p.name.getText(src) === 'children')
                  children = p.initializer.getText(src)
            if (!values.has(name)) values.set(name, new Map())
            values.get(name)!.set(first.text, [jsdoc(member), children])
          }
        }
        if (base !== 'Machine') continue
        for (const dec of ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : []) {
          const call = dec.expression
          if (!ts.isCallExpression(call)) continue
          const fn = call.expression.getText(src)
          const arg = call.arguments[0]
          // A region: `@region(Save) accessor save!: Save`.
          if (fn === 'region' && member.name && arg)
            regions.set(member.name.getText(src), arg.getText(src))
          if (fn === 'always' && member.name) docs.always.add(member.name.getText(src))
          if (fn === 'transition' && arg && ts.isObjectLiteralExpression(arg))
            for (const p of arg.properties)
              if (
                ts.isPropertyAssignment(p) &&
                p.name.getText(src) === 'event' &&
                ts.isStringLiteral(p.initializer)
              ) {
                const doc = jsdoc(member)
                if (doc) docs.events[p.initializer.text] = doc
              }
        }
        if ((ts.isMethodDeclaration(member) || ts.isGetAccessor(member)) && member.name) {
          const doc = jsdoc(member)
          if (doc) docs.events[member.name.getText(src)] ??= doc
        }
      }
    }
    // An emit: `this.emit(this.saveForm, …)` or `this.emit('saveForm', …)`.
    if (ts.isCallExpression(node) && node.expression.getText(src) === 'this.emit') {
      const a = node.arguments[0]
      if (a && ts.isPropertyAccessExpression(a)) docs.emits.add(a.name.text)
      if (a && ts.isStringLiteral(a)) docs.emits.add(a.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(src)

  // A state path's doc: go through the regions and children; else, a value that only one class has.
  const byValue = (v: string) => [...values.values()].flatMap(m => (m.has(v) ? [m.get(v)!] : []))
  for (const s of all) {
    if (!s.id) continue
    const parts = s.id.split('.')
    let cls: string | undefined = regions.get(parts[0]!)
    let doc: string | undefined
    if (cls && parts.length === 1) doc = classDoc.get(cls)
    for (const part of parts.slice(cls ? 1 : 0)) {
      const hit: [string | undefined, string | undefined] | undefined = cls
        ? values.get(cls)?.get(part)
        : byValue(part).length === 1
          ? byValue(part)[0]
          : undefined
      doc = hit?.[0]
      cls = hit?.[1]
    }
    if (doc) docs.states[s.id] = doc
  }
  return docs
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const comment = (s: string) => `<!-- ${s.replace(/--+/g, '–').replace(/\s+/g, ' ').trim()} -->`

/**
 * The machine as SCXML, with each note and reason as a comment. The ids are the chart's state
 * paths; a parallel root is `<parallel id="root">`.
 */
function scxml(
  g: Graph,
  title: string,
  notes: Record<string, Note>,
  reasons: Record<string, string>,
): string {
  const lines: string[] = []
  const pad = (n: number) => '  '.repeat(n)
  const from = new Map<string, Graph['transitions']>()
  for (const t of g.transitions) {
    if (/^(after |done: |error: )/.test(t.event))
      throw new Error(`${t.event}: delayed transitions and invokes have no SCXML form here`)
    from.set(t.source, [...(from.get(t.source) ?? []), t])
  }
  const body = (s: GraphState, n: number) => {
    if (s.invoke.length)
      throw new Error(`${s.id}: delayed transitions and invokes have no SCXML form here`)
    const logs = (names: string[], depth: number) =>
      names.map(a => `${pad(depth)}<log label="${esc(a)}"/>`)
    if (s.entry.length)
      lines.push(`${pad(n)}<onentry>`, ...logs(s.entry, n + 1), `${pad(n)}</onentry>`)
    if (s.exit.length) lines.push(`${pad(n)}<onexit>`, ...logs(s.exit, n + 1), `${pad(n)}</onexit>`)
    for (const t of from.get(s.id) ?? []) {
      const reason = reasons[`${t.event}@${t.source}`]
      if (reason) lines.push(`${pad(n)}${comment(reason)}`)
      const a = [
        t.event === 'always' ? '' : `event="${esc(t.event)}"`,
        t.guard ? `cond="${esc(t.guard)}"` : '',
        t.target !== undefined ? `target="${esc(t.target || 'root')}" type="internal"` : '',
      ].filter(Boolean)
      const acts = logs(t.actions, n + 1)
      lines.push(`${pad(n)}<transition ${a.join(' ')}${acts.length ? '>' : '/>'}`)
      if (acts.length) lines.push(...acts, `${pad(n)}</transition>`)
    }
    for (const c of s.children) node(c, n)
  }
  const node = (s: GraphState, n: number) => {
    const note = notes[noteKey(s.id)]
    if (note) lines.push(`${pad(n)}${comment(`${note.title}: ${note.summary}`)}`)
    if (s.type === 'history') {
      lines.push(`${pad(n)}<history id="${esc(s.id)}" type="${s.history ?? 'shallow'}"/>`)
      return
    }
    const tag = s.type === 'parallel' ? 'parallel' : s.type === 'final' ? 'final' : 'state'
    const init = s.type === 'compound' && s.initial ? ` initial="${esc(s.initial)}"` : ''
    lines.push(`${pad(n)}<${tag} id="${esc(s.id || 'root')}"${init}>`)
    body(s, n + 1)
    lines.push(`${pad(n)}</${tag}>`)
  }
  const r = g.root
  const head = `<scxml xmlns="http://www.w3.org/2005/07/scxml" xmlns:sy="https://ember-workbench.dev/switchyard" sy:descriptors="exact" version="1.0" name="${esc(g.name)}"`
  lines.push(
    '<?xml version="1.0" encoding="UTF-8"?>',
    comment(`${title}. Written by switchyard design from ${g.name}.`),
  )
  if (r.type === 'parallel') {
    lines.push(`${head} initial="root">`)
    node(r, 1)
  } else {
    lines.push(`${head}${r.initial ? ` initial="${esc(r.initial)}"` : ''}>`)
    body(r, 1)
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

/**
 * Type-checks and reads the design in `dir`. Problems with the design are in `problems`; a
 * missing file or a type error throws a {@link DesignError}.
 */
export async function analyzeDesign(
  dir: string,
  { legacy = false, typecheck = true }: AnalyzeOptions = {},
): Promise<Analysis> {
  dir = resolve(dir)
  for (const name of DESIGN_FILES)
    if (!existsSync(join(dir, name)))
      throw new DesignError(
        `${join(dir, name)} is missing. Run \`switchyard design new\` to start a design.`,
      )
  if (typecheck) {
    const errors = await typeErrors(dir, legacy)
    if (errors) throw new DesignError(`The type check failed.\n${errors.trimEnd()}`)
  }
  const module = await importModule(join(dir, 'design.ts'), {
    legacy,
    alias: { [CONTRACT]: contractModule },
  })
  const d = module['default'] as Design<Record<string, unknown>> | undefined
  if (!d || !isFunction(d.machine) || !isFunction(d.create))
    throw new DesignError(`${join(dir, 'design.ts')} must export default defineDesign({...}).`)
  const ts = (await import('typescript')).default
  const cls = d.machine as unknown as MachineClass
  const problems: string[] = []
  const graph = toGraph(cls, cls.name)
  const all = states(graph)
  const ids = new Set(all.map(s => s.id))
  const docs = readDocs(ts, join(dir, 'machine.ts'), all)

  // ---------------------------------------------------------------- notes
  const firstSentence = (t: string) => t.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? t
  const notes: Record<string, Note> = {}
  for (const s of all) {
    const key = noteKey(s.id)
    const doc = s.id ? docs.states[s.id] : docs.root
    const extra = d.notes?.[key] ?? {}
    const title = extra.title ?? (s.id ? s.key : d.title)
    const summary = extra.summary ?? (doc ? firstSentence(doc) : undefined)
    const body = extra.body ?? doc ?? summary
    if (!summary || !body) {
      problems.push(
        `state "${s.id || 'root'}" has no note: give it JSDoc in machine.ts or notes.${key} in design.ts`,
      )
      continue
    }
    notes[key] = { ...extra, title, summary, body }
  }
  for (const key of Object.keys(d.notes ?? {}))
    if (!all.some(s => noteKey(s.id) === key)) problems.push(`notes.${key} names no state`)

  // ---------------------------------------------------------------- reasons
  const reasons: Record<string, string> = {}
  for (const t of graph.transitions) {
    const k = `${t.event}@${t.source}`
    // An eventless transition has the JSDoc of its `@always` method, which is its action.
    const method = t.event === 'always' ? t.actions.find(a => docs.always.has(a)) : t.event
    const r = d.reasons?.[k] ?? (method ? docs.events[method] : undefined)
    if (r) reasons[k] = r
    else
      problems.push(
        `transition ${t.source} --${t.event}--> ${t.target ?? '(no target)'} has no reason: give ${method ?? 'its @always method'} JSDoc or reasons["${k}"]`,
      )
  }
  for (const k of Object.keys(d.reasons ?? {}))
    if (!graph.transitions.some(t => `${t.event}@${t.source}` === k))
      problems.push(`reasons["${k}"] names no transition`)

  // ---------------------------------------------------------------- events
  const machineEvents = new Set(describeInterface(cls).events.map(e => e.name))
  const specs = Object.fromEntries(Object.values(d.events).flatMap(g => Object.entries(g)))
  const covered = new Set<string>()
  for (const [name, spec] of Object.entries(specs)) {
    if (machineEvents.has(name)) covered.add(name)
    else if (!spec.via && !spec.call)
      problems.push(
        `events.${name} is not an event of the machine: give it via (a plain method) or call`,
      )
    for (const v of spec.via ?? []) {
      if (!machineEvents.has(v))
        problems.push(`events.${name}.via names "${v}", which is not an event of the machine`)
      covered.add(v)
    }
    if (
      !spec.call &&
      !machineEvents.has(name) &&
      !isFunction((cls.prototype as Record<string, unknown>)[name])
    )
      problems.push(`events.${name}: the machine has no method ${name}`)
  }
  for (const e of machineEvents)
    if (!covered.has(e)) problems.push(`event ${e} is in no events group (and no via names it)`)

  // ---------------------------------------------------------------- actions
  const named = new Set<string>(docs.emits)
  for (const s of all) for (const a of [...s.entry, ...s.exit]) named.add(a)
  // The method of a transition is not a named action: its JSDoc is the reason.
  for (const t of graph.transitions)
    for (const a of t.actions)
      if (a !== t.event && !(t.event === 'always' && docs.always.has(a))) named.add(a)
  for (const a of named) if (!d.actions[a]) problems.push(`action ${a} has no line in actions`)
  for (const a of Object.keys(d.actions))
    if (!named.has(a)) problems.push(`actions.${a} is not an emit or an action of the machine`)

  // ---------------------------------------------------------------- the rendered UI
  const ui = readFileSync(join(dir, 'ui.html'), 'utf8')
  const inputs = d.inputs ?? {}
  const attrs = (name: string) =>
    [...ui.matchAll(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)')`, 'g'))].map(m => m[1] ?? m[2]!)
  for (const json of attrs('data-args')) {
    let value: unknown
    try {
      value = JSON.parse(json.replaceAll('&quot;', '"'))
    } catch {
      value = undefined
    }
    if (!Array.isArray(value)) problems.push(`ui.html: data-args='${json}' must be a JSON array`)
  }
  for (const ev of attrs('data-send'))
    if (!specs[ev]) problems.push(`ui.html: data-send="${ev}" names no event in design.ts`)
  for (const on of attrs('data-on'))
    for (const pair of on.split(/\s+/).filter(Boolean)) {
      const ev = pair.split(':')[1]
      if (!ev || !specs[ev])
        problems.push(
          `ui.html: data-on="${on}": "${pair}" must be domEvent:event, with an event in design.ts`,
        )
    }
  for (const attr of ['data-when', 'data-when-not'])
    for (const list of attrs(attr))
      for (const p of list.split(/[\s|]+/).filter(Boolean))
        if (!ids.has(p)) problems.push(`ui.html: ${attr}="${list}": "${p}" is not a state path`)
  for (const inp of attrs('data-input'))
    if (!inputs[inp]) problems.push(`ui.html: data-input="${inp}" names no input`)
  for (const w of attrs('data-text'))
    if (!d.watch?.[w]) problems.push(`ui.html: data-text="${w}" names no watch value`)
  for (const name of Object.keys(inputs))
    if (!/^[A-Za-z_$][\w$]*$/.test(name))
      problems.push(`inputs: ${JSON.stringify(name)} must be an identifier`)
  for (const [name, spec] of Object.entries(inputs))
    if (spec.sends && !specs[spec.sends])
      problems.push(`inputs.${name}.sends names no event in design.ts`)
  for (const [key, ev] of Object.entries(d.keys ?? {}))
    if (!specs[ev]) problems.push(`keys.${key} names no event in design.ts`)
  if (!/data-send=|data-on=/.test(ui) && !d.setup)
    problems.push('ui.html sends no events: use data-send or data-on, or a setup script')
  if (/<script[\s>]/i.test(ui))
    problems.push('ui.html has a script: put page code in setup and draw in design.ts')

  // ---------------------------------------------------------------- the document header
  for (const link of d.links ?? [])
    if (!isSafeLink(link.href))
      problems.push(
        `links: ${JSON.stringify(link.href)} must be an http(s) URL or a relative path (docs/spec.md, ../spec.md, /spec, #part)`,
      )
  if (!d.owner?.trim()) problems.push('owner is empty: say who owns the design')
  if (!d.changelog?.length) problems.push('changelog is empty: add a row for the first draft')
  for (const row of d.changelog ?? [])
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !row.author || !row.change)
      problems.push(
        `changelog row ${JSON.stringify(row)} needs a YYYY-MM-DD date, an author and a change`,
      )
  if (d.status && !['Draft', 'In review', 'Approved'].includes(d.status))
    problems.push(`status "${d.status}" must be Draft, In review or Approved`)

  // ---------------------------------------------------------------- screens
  const leaves = all.filter(s => s.id && !s.children.length && s.type !== 'history').map(s => s.id)
  if (d.screens) {
    for (const leaf of leaves)
      if (!d.screens[leaf])
        problems.push(
          `screens: state "${leaf}" has no screen: give a design ref, or { ui: false, why }`,
        )
    for (const [state, screen] of Object.entries(d.screens)) {
      if (!ids.has(state)) problems.push(`screens[${JSON.stringify(state)}] names no state`)
      if (!isString(screen)) {
        if (!screen.why?.trim())
          problems.push(`screens[${JSON.stringify(state)}]: ui: false needs a reason in why`)
        continue
      }
      if (!/^https:\/\//i.test(screen) && (!isSafeLink(screen) || screen.startsWith('/'))) {
        problems.push(
          `screens[${JSON.stringify(state)}]: ${JSON.stringify(screen)} must be a relative path or an https URL`,
        )
        continue
      }
      const file = screen.replace(/[#?].*$/, '')
      if (!/^https:/i.test(screen) && !existsSync(join(dir, file)))
        problems.push(`screens[${JSON.stringify(state)}]: ${file} is not a file`)
    }
  }

  // ---------------------------------------------------------------- SCXML, from the graph
  let xml = ''
  try {
    xml = scxml(graph, d.title, notes, reasons)
    // The conds and logs are names only; stubs let fromScxml read the document back.
    const guards = Object.fromEntries(
      graph.transitions.filter(t => t.guard).map(t => [t.guard!, () => true]),
    )
    const back = shape(toGraph(fromScxml(xml, { guards }), graph.name))
    const want = shape(graph)
    const lost = want.filter(x => !back.includes(x))
    const extra = back.filter(x => !want.includes(x))
    if (lost.length || extra.length)
      problems.push(
        `SCXML round trip differs: missing ${JSON.stringify(lost.slice(0, 5))}, extra ${JSON.stringify(extra.slice(0, 5))}`,
      )
  } catch (e) {
    problems.push(`SCXML: ${(e as Error).message}`)
  }

  // ---------------------------------------------------------------- the other targets
  const targets: DesignTarget[] = []
  // A table of orders, not of order machines.
  const record = cls.name.replace(/Machine$/, '') || cls.name
  const target = (id: string, label: string, about: string, make: () => string) => {
    let source: string
    try {
      source = make().trimEnd()
    } catch (e) {
      // A target cannot hold each machine (a row has no column for a history state, for example).
      source = `// This machine has no ${label} form.\n// ${(e as Error).message}`
    }
    targets.push({ id, label, about, source })
  }
  target('class', 'Class', 'The Switchyard model: the source of each other view.', () =>
    readFileSync(join(dir, 'machine.ts'), 'utf8'),
  )
  target('xstate', 'xstate', 'xstate v5 JSON, from toXState. Stately Studio reads it.', () =>
    JSON.stringify(toXState(cls, cls.name), null, 2),
  )
  target('mermaid', 'Mermaid', 'A Mermaid state diagram, from toMermaid.', () => toMermaid(graph))
  target('drizzle', 'Drizzle', 'A Drizzle table with one state column for each region.', () =>
    toDrizzle(cls, { name: record }),
  )
  target('prisma', 'Prisma', 'A Prisma model with one state column for each region.', () =>
    toPrisma(cls, { name: record }),
  )
  target(
    'server',
    'Server',
    'Server code that saves the machine to a row and restores it from one.',
    () => toRowCodec(cls, { name: record }),
  )

  // ---------------------------------------------------------------- tours, run as checks
  const tourResults: TourResult[] = []
  const runTour = (tour: Tour): string[] => {
    const failures: string[] = []
    const input = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.value]))
    const m = d.create(input) as Running
    let emitted: string[] = []
    for (const a of docs.emits) m.on(a, () => emitted.push(a))
    const call = (ev: string, args?: unknown[]) => {
      const spec = specs[ev]
      if (!spec) throw new Error(`no event ${ev} in design.ts`)
      const a = args ?? (isFunction(spec.args) ? spec.args(ctx) : (spec.args ?? []))
      if (spec.call) spec.call(ctx, ...a)
      else (m[ev] as (...x: unknown[]) => void)(...a)
    }
    const ctx: Ctx<Record<string, unknown>> = {
      machine: m,
      input,
      root: undefined as unknown as HTMLElement,
      store: {},
      send: (ev, ...args) => call(ev, args),
      render: () => {},
    }
    tour.steps.forEach((step, i) => {
      const at = `step ${i + 1}`
      emitted = []
      Object.assign(input, step.input ?? {})
      // The check has no page: `args` that read the page give other values there, or throw.
      if (step.send && !step.args && isFunction(specs[step.send]?.args))
        failures.push(
          `${at} sends ${step.send}, whose args read the page: give the step its own args`,
        )
      try {
        if (step.send) call(step.send, step.args)
      } catch (e) {
        failures.push(`${at} (${step.send}): ${(e as Error).message}`)
        return
      }
      const on = new Set(
        m
          .snapshot()
          .configuration.flatMap(leaf =>
            leaf.split('.').map((_, j, ps) => ps.slice(0, j + 1).join('.')),
          ),
      )
      for (const [region, value] of Object.entries(step.expect ?? {})) {
        const path = region ? `${region}.${value}` : value
        if (!ids.has(path)) failures.push(`${at}: expect names no state "${path}"`)
        else if (!on.has(path)) {
          const now = [...on].filter(
            p =>
              p.startsWith(region ? `${region}.` : '') &&
              p.split('.').length === path.split('.').length,
          )
          failures.push(
            `${at} (${step.send ?? 'no event'}): expected ${path}, but ${region || 'the machine'} is in ${now.join(', ') || 'nothing'}`,
          )
        }
      }
      for (const e of step.emits ?? [])
        if (!emitted.includes(e))
          failures.push(
            `${at} (${step.send}): expected emit ${e}, got ${emitted.join(', ') || 'none'}`,
          )
    })
    return failures
  }
  // Switchyard warns on each event that no transition handles; a tour sends such events on purpose.
  const warn = console.warn
  console.warn = () => {}
  try {
    for (const tour of d.tours ?? []) {
      let failures: string[]
      try {
        failures = runTour(tour)
      } catch (e) {
        failures = [(e as Error).message]
      }
      tourResults.push({ name: tour.name, ok: !failures.length, failures })
      for (const f of failures) problems.push(`tour "${tour.name}": ${f}`)
    }
  } finally {
    console.warn = warn
  }
  if (!(d.tours ?? []).some(t => t.steps.some(s => s.expect)))
    problems.push('no tour has an expect step: write at least one tour that checks the machine')

  return {
    title: d.title,
    summary: d.summary,
    name: graph.name,
    links: d.links ?? [],
    status: d.status ?? 'Draft',
    owner: d.owner ?? '',
    changelog: d.changelog ?? [],
    graph,
    svg: await toSvg(graph, { direction: 'RIGHT' }),
    scxml: xml,
    targets,
    notes,
    reasons,
    eventDocs: docs.events,
    actions: d.actions,
    emits: [...docs.emits],
    tours: tourResults,
    checks: (d.tours ?? []).reduce(
      (n, t) => n + t.steps.filter(s => s.expect || s.emits).length,
      0,
    ),
    screens: d.screens ?? {},
    leaves,
    machineClass: cls,
    source: d as Design<unknown>,
    problems,
  }
}
