// The page script of a machine design. It runs the design's machine and connects it to the
// rendered UI (ui.html), the event console, the chart, the XML, the targets and the log.
// `switchyard design build` bundles it with the design (`@design`) and puts it in the page.
import { isFunction, isPlainObject, isString } from '@sindresorhus/is'
import design from '@design'
import {
  noteKey,
  type Ctx,
  type Design,
  type EventSpec,
  type InputSpec,
  type InputValues,
  type Note,
  type TourStep,
} from '../design.js'

interface GraphState {
  id: string
  key: string
  type: string
  entry: string[]
  exit: string[]
  children: GraphState[]
}
interface GraphTransition {
  source: string
  target?: string
  event: string
  guard?: string
  actions: string[]
}
interface Data {
  name: string
  graph: { root: GraphState; transitions: GraphTransition[] }
  scxml: string
  targets: { id: string; label: string; about: string; source: string }[]
  notes: Record<string, Note>
  reasons: Record<string, string>
  actions: Record<string, string>
  emits: string[]
}
interface Entry {
  label: string
  origin: string
  edges: GraphTransition[]
  changes: [string, string, string][]
  actions: string[]
  emitted: string[]
  error?: string
}
type Machine = Record<string, unknown> & {
  snapshot(): { configuration: string[] }
  inspect(f: (e: unknown) => void): void
  on(e: string, f: (x: unknown) => void): void
  can: Record<string, boolean>
}

const d = design as unknown as Design<Machine>
const data = JSON.parse(document.getElementById('sd-data')!.textContent!) as Data
const q = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) =>
  root.querySelector(sel) as T
const qa = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll(sel)) as T[]
const esc = (s: string) =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const fmt = (v: unknown): string => (isString(v) ? `"${v}"` : (JSON.stringify(v) ?? String(v)))

// ------------------------------------------------------------------ the graph
const allStates: GraphState[] = []
;(function walk(s: GraphState) {
  allStates.push(s)
  s.children.forEach(walk)
})(data.graph.root)
const byId = new Map(allStates.map(s => [s.id, s]))
/** The regions: the root's children when the root is parallel, else the root alone. */
const regions = data.graph.root.type === 'parallel' ? data.graph.root.children : [data.graph.root]
const specs: Record<string, EventSpec<Machine>> = Object.fromEntries(
  Object.values(d.events).flatMap(g => Object.entries(g)),
)
/** The chart events an event button stands for: itself, or the events its plain method sends. */
const chartEvents = (ev: string) => [ev, ...(specs[ev]?.via ?? [])]

// ------------------------------------------------------------------ the machine
const root = q('[data-ui]')
const input: InputValues = {}
let m: Machine
let pending: Entry | undefined
let log: Entry[] = []
let last: GraphTransition[] = []
const ctx: Ctx<Machine> = {
  get machine() {
    return m
  },
  input,
  root,
  store: {},
  send: (ev, ...args) => send(ev, args.length ? args : undefined, 'ui'),
  render: () => render(),
}

type Microstep = {
  type: string
  transitions?: { source: string; targets: string[]; eventType?: string }[]
  event?: { type: string }
}

/** The transition of the chart that the machine took, or undefined when the chart has none. */
function chartEdge(
  source: string,
  target: string | undefined,
  event: string | undefined,
): GraphTransition | undefined {
  const same = data.graph.transitions.filter(
    g => g.source === source && (g.target ?? g.source) === (target ?? source),
  )
  // An eventless transition runs in the step of the event before it.
  return same.find(g => g.event === event) ?? same.find(g => g.event === 'always')
}

/** Records the transitions of one microstep of the machine in the pending log entry. */
function recordStep(step: Microstep): void {
  if (!pending || step.type !== '@xstate.microstep') return
  const event = step.event?.type
  for (const { source, targets } of step.transitions ?? []) {
    const target = targets[0]
    pending.edges.push(
      chartEdge(source, target, event) ?? { source, target, event: event ?? '?', actions: [] },
    )
  }
}

/** The text of an emit: its name and its payload, without `type`. */
function emitText(name: string, e: unknown): string {
  const payload = isPlainObject(e) ? Object.entries(e).filter(([k]) => k !== 'type') : []
  return `${name}(${payload.map(([k, v]) => `${k}: ${fmt(v)}`).join(', ')})`
}

function boot(): void {
  for (const [k, v] of Object.entries(d.inputs ?? {})) input[k] = v.value
  for (const k of Object.keys(ctx.store)) delete ctx.store[k]
  m = d.create(input)
  m.inspect(e => recordStep(e as Microstep))
  for (const name of data.emits) m.on(name, e => pending?.emitted.push(emitText(name, e)))
  last = []
}

function activePaths(): Set<string> {
  const out = new Set<string>([''])
  for (const leaf of m.snapshot().configuration) {
    const parts = leaf.split('.')
    parts.forEach((_, i) => out.add(parts.slice(0, i + 1).join('.')))
  }
  return out
}

const can = (ev: string): boolean => {
  const spec = specs[ev]
  if (spec?.can) return spec.can(m, ctx)
  if (spec?.via || spec?.call) return true
  return !!m.can[ev]
}

/** The values in "State now": each region's state, then the design's watch values. */
function view(): Record<string, string> {
  const on = activePaths()
  const out: Record<string, string> = {}
  for (const r of regions) {
    const leaf = [...on]
      .filter(p => (r.id ? p.startsWith(`${r.id}.`) : p))
      .sort((a, b) => b.split('.').length - a.split('.').length)[0]
    out[r.key || data.name] = leaf ? leaf.slice(r.id ? r.id.length + 1 : 0) : '—'
  }
  for (const [k, f] of Object.entries(d.watch ?? {})) out[k] = f(m, input)
  return out
}

const argsOf = (ev: string, args?: unknown[]): unknown[] => {
  if (args) return args
  const a = specs[ev]?.args
  return isFunction(a) ? a(ctx) : (a ?? [])
}

/** Calls the event with its warnings off. Returns the message of an error that it throws. */
function invoke(spec: EventSpec<Machine>, ev: string, a: unknown[]): string | undefined {
  const warn = console.warn
  console.warn = () => {} // Switchyard warns on each event that no transition handles; the log says so.
  try {
    if (spec.call) spec.call(ctx, ...a)
    else (m[ev] as (...x: unknown[]) => void)(...a)
    return undefined
  } catch (e) {
    return (e as Error).message
  } finally {
    console.warn = warn
  }
}

/** The actions that ran: exits, the transitions' own actions, then entries. */
function ranActions(edges: GraphTransition[], was: Set<string>, now: Set<string>): string[] {
  const actions: string[] = []
  for (const p of was) if (!now.has(p)) actions.push(...(byId.get(p)?.exit ?? []))
  // The method of a transition is not a named action; only an action with a line is.
  for (const t of edges) actions.push(...t.actions.filter(x => x !== t.event && x in data.actions))
  for (const p of now) if (!was.has(p)) actions.push(...(byId.get(p)?.entry ?? []))
  return actions
}

/** Sends one event, records what it did, and draws everything again. */
function send(ev: string, args?: unknown[], origin = 'console'): void {
  const spec = specs[ev]
  if (!spec) return
  const a = argsOf(ev, args)
  const before = view()
  const was = activePaths()
  const entry: Entry = {
    label: `${ev}(${a.map(fmt).join(', ')})`,
    origin,
    edges: [],
    changes: [],
    actions: [],
    emitted: [],
  }
  // The event can send others (`ctx.send`): each has its own entry, and then this one goes on.
  const outer = pending
  pending = entry
  const error = invoke(spec, ev, a)
  if (error !== undefined) entry.error = error
  const now = activePaths()
  const after = view()
  for (const k of Object.keys(after))
    if (before[k] !== after[k]) entry.changes.push([k, before[k], after[k]])
  entry.actions.push(...ranActions(entry.edges, was, now))
  last = entry.edges
  log.unshift(entry)
  pending = outer
  render(after, true)
  flashActions(entry)
}

// ------------------------------------------------------------------ the rendered UI
/** True when one of the state paths of the list (split by space or `|`) is on. */
const anyOn = (list: string, on: Set<string>) =>
  list
    .split(/[\s|]+/)
    .filter(Boolean)
    .some(p => on.has(p))

/** True when `data-when` has a state that is on, and `data-when-not` has none. */
function isShown(el: HTMLElement, on: Set<string>): boolean {
  const { when, whenNot } = el.dataset
  return (!when || anyOn(when, on)) && !(whenNot && anyOn(whenNot, on))
}

/** Fills the input controls of the page with the values of the inputs. */
function drawInputValues(): void {
  for (const el of qa<HTMLInputElement | HTMLSelectElement>('[data-input]', document)) {
    const v = input[el.dataset.input!]
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = !!v
    else el.value = String(v)
  }
}

/** Shows, hides and fills the ui.html elements from the machine's state. */
function drawUi(on: Set<string>): void {
  // For a browser test: the state of the machine on the UI, as `exposeMachine` of
  // @switchyard-ts/test puts it on an app. A test reads it with `toBeInState`.
  root.setAttribute('data-machine', data.name)
  root.setAttribute('data-state', m.snapshot().configuration.join(' '))
  for (const el of qa('[data-when], [data-when-not]', root)) el.hidden = !isShown(el, on)
  for (const el of qa('[data-text]', root))
    el.textContent = d.watch?.[el.dataset.text!]?.(m, input) ?? ''
  for (const el of qa('[data-send]', root)) el.classList.toggle('sd-cannot', !can(el.dataset.send!))
  drawInputValues()
  d.draw?.(ctx)
}

type Control = HTMLInputElement | HTMLSelectElement

/** Adds the control of an input that ui.html leaves out to the strip above it. */
function addControl(name: string, spec: InputSpec): Control {
  const strip = q('#inputs')
  const label = document.createElement('label')
  label.innerHTML = spec.options
    ? `${esc(spec.label)} <select data-input="${esc(name)}"></select>`
    : `<input type="checkbox" data-input="${esc(name)}"> ${esc(spec.label)}`
  strip.append(label)
  strip.hidden = false
  return q(`[data-input="${CSS.escape(name)}"]`, label)
}

/** Fills the input controls: those in ui.html, and a strip above it for inputs it leaves out. */
function setupInputs(): void {
  for (const [name, spec] of Object.entries(d.inputs ?? {})) {
    const el =
      root.querySelector<Control>(`[data-input="${CSS.escape(name)}"]`) ?? addControl(name, spec)
    if (el instanceof HTMLSelectElement && spec.options)
      el.innerHTML = Object.entries(spec.options)
        .map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`)
        .join('')
    el.addEventListener('change', () => {
      input[name] = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value
      if (spec.sends) send(spec.sends, undefined, 'input')
      else render()
    })
  }
}

function wireUi(): void {
  root.addEventListener('click', e => {
    const el = (e.target as Element).closest<HTMLElement>('[data-send]')
    if (!el || !root.contains(el)) return
    el.closest('details')?.removeAttribute('open')
    el.classList.remove('sd-sent')
    void el.offsetWidth
    el.classList.add('sd-sent')
    send(
      el.dataset.send!,
      el.dataset.args ? (JSON.parse(el.dataset.args) as unknown[]) : undefined,
      'ui',
    )
  })
  for (const el of qa('[data-on]', root))
    for (const pair of el.dataset.on!.split(/\s+/).filter(Boolean)) {
      const [dom, ev] = pair.split(':')
      el.addEventListener(dom, () => send(ev, undefined, 'ui'))
    }
  root.addEventListener('keydown', e => {
    const ev = d.keys?.[e.key]
    // A text field keeps its keys. Escape is the exception: it closes the layer that the field is in.
    const field = (e.target as Element).closest('input, select, textarea')
    if (!ev || (field && e.key !== 'Escape')) return
    e.preventDefault()
    if (field) root.focus()
    send(ev, undefined, 'key')
  })
  // A hover on a control lights its transitions; a hover on a part shown by state lights the state.
  root.addEventListener('pointerover', e => hint(e.target as Element))
  root.addEventListener('focusin', e => hint(e.target as Element))
  root.addEventListener('pointerleave', () => preview([]))
}

function hint(t: Element): void {
  const sender = t.closest<HTMLElement>('[data-send], [data-on]')
  if (sender && root.contains(sender)) {
    const evs = sender.dataset.send
      ? [sender.dataset.send]
      : sender.dataset.on!.split(/\s+/).map(p => p.split(':')[1])
    return preview(evs.flatMap(chartEvents), evs)
  }
  const part = t.closest<HTMLElement>('[data-when]')
  preview([], [], part && root.contains(part) ? part.dataset.when!.split(/[\s|]+/) : [])
}

// ------------------------------------------------------------------ the chart
const chart = q('#view-chart')
const svg = q<SVGSVGElement>('svg', chart)
const natural = { w: svg.width.baseVal.value, h: svg.height.baseVal.value }
let zoom = 0.8
function setZoom(z: number): void {
  zoom = Math.min(1.5, Math.max(0.2, z))
  svg.style.width = `${natural.w * zoom}px`
  svg.style.height = `${natural.h * zoom}px`
  q('#zoom-level').textContent = `${Math.round(zoom * 100)}%`
}
const edgeEl = (t: GraphTransition) =>
  svg.querySelector<SVGGElement>(
    `[data-source="${CSS.escape(t.source)}"][data-target="${CSS.escape(t.target ?? t.source)}"][data-event="${CSS.escape(t.event)}"]`,
  ) ??
  svg.querySelector<SVGGElement>(
    `[data-source="${CSS.escape(t.source)}"][data-target="${CSS.escape(t.target ?? t.source)}"]`,
  )
const stateEl = (path: string) =>
  svg.querySelector<SVGGElement>(`[data-state="${CSS.escape(path)}"]`)

function reveal(path: string): void {
  const g = stateEl(path)
  if (!g || tab !== 'chart') return
  const b = g.getBBox()
  const [x, y, w, h] = [b.x * zoom, b.y * zoom, b.width * zoom, b.height * zoom]
  const { scrollLeft: l, scrollTop: t, clientWidth: cw, clientHeight: ch } = chart
  if (x < l || x + w > l + cw) chart.scrollLeft = Math.max(0, x + w / 2 - cw / 2)
  if (y < t || y + h > t + ch) chart.scrollTop = Math.max(0, y + h / 2 - ch / 2)
}

function drawChart(on: Set<string>, scroll: boolean): void {
  for (const g of qa<SVGGElement>('[data-state]', svg))
    g.classList.toggle('sy-active', on.has(g.dataset.state!))
  for (const g of qa<SVGGElement>('.sy-last', svg)) g.classList.remove('sy-last')
  for (const t of last) {
    const g = edgeEl(t)
    g?.classList.add('sy-last')
    g?.parentNode?.appendChild(g)
  }
  if (scroll && last[0]) reveal(last[0].target ?? last[0].source)
}

/** Lights the transitions of some events, the console buttons, and the states a UI part shows in. */
function preview(events: string[], buttons: string[] = [], states: string[] = []): void {
  svg.classList.toggle('is-previewing', events.length > 0)
  for (const g of qa<SVGGElement>('.sy-transition', svg))
    g.classList.toggle('sy-preview', events.includes(g.dataset.event!))
  for (const g of qa<SVGGElement>('.sy-hinted', svg)) g.classList.remove('sy-hinted')
  for (const s of states) stateEl(s)?.classList.add('sy-hinted')
  for (const b of qa('.ev', q('#events')))
    b.classList.toggle('is-linked', buttons.includes(b.dataset.ev!))
  for (const l of qa('.ln[data-xml-edge]', q('#xml')))
    l.classList.toggle('is-preview', events.includes(l.dataset.xmlEdge!.split('|')[1]))
}

// ------------------------------------------------------------------ the note on a state
let noted: string | undefined

/** The list of the transitions from a state, with the reason of each. */
function transitionsHtml(path: string): string {
  const out = data.graph.transitions.filter(t => t.source === path)
  if (!out.length) return ''
  const items = out
    .map(
      t =>
        `<li><code>${esc(t.event)}</code>${t.guard ? ` <code>[${esc(t.guard)}]</code>` : ''} → <code>${esc(t.target ?? '(stays)')}</code><br><span class="reason">${esc(data.reasons[`${t.event}@${t.source}`] ?? '')}</span></li>`,
    )
    .join('')
  return `<p class="note-label">Transitions from here, and why</p><ul>${items}</ul>`
}

/** The hints of a note: the requirements and the code paths. */
function noteHints(n: Note): string {
  const reqs = n.reqs?.length
    ? `<p class="hint">Requirements: ${n.reqs.map(esc).join(', ')}</p>`
    : ''
  const paths = n.paths?.length
    ? `<p class="hint">Code: ${n.paths.map(p => `<code>${esc(p)}</code>`).join(', ')}</p>`
    : ''
  return `${reqs}\n    ${paths}`
}

/** The line about the parts of the rendered UI that show in a state. */
function shownByHtml(count: number): string {
  if (!count) return ''
  const words = count > 1 ? 's show' : ' shows'
  return `<p class="note-label">In the rendered UI</p><p class="hint">${count} part${words} in this state, outlined above while this note is open.</p>`
}

/** The panel of the note of a state. */
function noteHtml(path: string, n: Note, shownBy: number): string {
  const isOn = activePaths().has(path)
  const body = (n.body ?? '')
    .split('\n\n')
    .map(p => `<p>${esc(p)}</p>`)
    .join('')
  return `
    <button type="button" class="note-close" data-close-note aria-label="Close the note">×</button>
    <p class="note-path">${esc(path || data.name)}${isOn ? ' <span class="pill">on now</span>' : ''}</p>
    <h3>${esc(n.title ?? path)}</h3>
    <p class="note-summary">${esc(n.summary ?? '')}</p>
    ${body}
    ${noteHints(n)}
    ${transitionsHtml(path)}
    ${shownByHtml(shownBy)}`
}

function showNote(path: string): void {
  noted = path
  const n = data.notes[noteKey(path)]
  for (const g of qa<SVGGElement>('.sy-noted', svg)) g.classList.remove('sy-noted')
  for (const el of qa('.sd-linked', root)) el.classList.remove('sd-linked')
  if (!n) return void (q('#note').innerHTML = '')
  if (path) stateEl(path)?.classList.add('sy-noted')
  const shownBy = qa('[data-when]', root).filter(el =>
    el.dataset.when!.split(/[\s|]+/).includes(path),
  )
  q('#note').innerHTML = noteHtml(path, n, shownBy.length)
  for (const el of shownBy) el.classList.add('sd-linked')
}

// Transition tooltips: the event, the guard and the reason.
for (const g of qa<SVGGElement>('.sy-transition', svg)) {
  const t = data.graph.transitions.find(
    x =>
      x.source === g.dataset.source &&
      (x.target ?? x.source) === g.dataset.target &&
      x.event === g.dataset.event,
  )
  const reason = t ? data.reasons[`${t.event}@${t.source}`] : undefined
  if (!reason) continue
  const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
  title.textContent = `${t!.event}${t!.guard ? ` [${t!.guard}]` : ''}: ${reason}`
  g.prepend(title)
}

// ------------------------------------------------------------------ the XML and the text views
/** The state attribute of an SCXML line that opens a state. Keeps the stack of open states. */
function xmlStateAttr(line: string, stack: string[]): string {
  const open = line.match(/<(state|parallel|final|history) id="([^"]*)"/)
  if (!open) {
    if (/<\/(state|parallel|final)>/.test(line)) stack.pop()
    return ''
  }
  const id = open[2] === 'root' ? '' : open[2]
  if (!/\/>\s*$/.test(line)) stack.push(id)
  return ` data-xml-state="${esc(id)}"`
}

/** The edge attribute of an SCXML transition line: `source|event|target`. */
function xmlEdgeAttr(line: string, source: string): string {
  const event = line.match(/ event="([^"]*)"/)?.[1] ?? 'always'
  const target = line.match(/ target="([^"]*)"/)?.[1]
  return ` data-xml-edge="${esc(`${source}|${event}|${target === 'root' ? '' : (target ?? source)}`)}"`
}

/** The data attribute of an SCXML line: its state, or its transition. */
function xmlAttrs(line: string, stack: string[]): string {
  const attrs = xmlStateAttr(line, stack)
  return /<transition[\s>]/.test(line) ? xmlEdgeAttr(line, stack[stack.length - 1] ?? '') : attrs
}

/** One SCXML line as HTML, with its comments, tags and attributes coloured. */
function xmlLineHtml(line: string, attrs: string): string {
  const body = esc(line)
    .replace(/(&lt;!--.*?--&gt;)/g, '<span class="c">$1</span>')
    .replace(/(&lt;\/?[\w:?]+)/g, '<span class="t">$1</span>')
    .replace(/([\w:]+)=(&quot;.*?&quot;)/g, '<span class="a">$1</span>=$2')
  return `<span class="ln"${attrs}>${body || ' '}</span>`
}

/** Draws the SCXML as numbered lines, each state and transition line keyed to the chart. */
function drawXml(): void {
  const stack: string[] = []
  const html = data.scxml.split('\n').map(line => xmlLineHtml(line, xmlAttrs(line, stack)))
  q('#xml').innerHTML = html.join('')
}
const plain = (el: HTMLElement, text: string) =>
  (el.innerHTML = text
    .split('\n')
    .map(l => `<span class="ln">${esc(l) || ' '}</span>`)
    .join(''))

function drawXmlState(on: Set<string>): void {
  for (const l of qa('.ln[data-xml-state]', q('#xml')))
    l.classList.toggle(
      'is-on',
      on.has(l.dataset.xmlState!) && byId.get(l.dataset.xmlState!)?.children.length === 0,
    )
  const keys = new Set(last.map(t => `${t.source}|${t.event}|${t.target ?? t.source}`))
  for (const l of qa('.ln[data-xml-edge]', q('#xml')))
    l.classList.toggle('is-last', keys.has(l.dataset.xmlEdge!))
}

const targets = new Map(data.targets.map(t => [t.id, t]))
q('#tabs').insertAdjacentHTML(
  'beforeend',
  data.targets
    .map(
      t =>
        `<button type="button" role="tab" data-tab="${esc(t.id)}" aria-selected="false">${esc(t.label)}</button>`,
    )
    .join(''),
)

let tab = 'chart'
/** Shows the chart, the live XML, or the machine as one target format. */
function showTab(name: string): void {
  tab = name
  const target = targets.get(name)
  const view = target ? 'target' : name
  for (const b of qa('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === name))
  for (const v of qa('[data-view]')) v.hidden = v.dataset.view !== view
  q('#zoom').hidden = name !== 'chart'
  q('#copy').hidden = name === 'chart'
  q('#legend').hidden = !!target
  q('#target-about').textContent = target?.about ?? ''
  if (target) plain(q('#target'), target.source)
  // Scroll the view, not the page: the page can be in a frame of a document.
  const line = name === 'xml' ? q('.ln.is-last, .ln.is-on', q('#xml')) : null
  if (line) q('#view-xml').scrollTop = Math.max(0, line.offsetTop - q('#view-xml').clientHeight / 2)
}

// ------------------------------------------------------------------ the readout, console, actions and log
let prevView: Record<string, string> = {}
function drawNow(v: Record<string, string>, flash: boolean): void {
  const regionKeys = new Set(regions.map(r => r.key || data.name))
  q('#now').innerHTML = Object.entries(v)
    .map(([k, val]) => {
      const changed = flash && prevView[k] !== undefined && prevView[k] !== val
      return `<div class="now-row${regionKeys.has(k) ? ' is-region' : ''}${changed ? ' is-changed' : ''}"><dt>${esc(k)}</dt><dd>${esc(val)}</dd></div>`
    })
    .join('')
  prevView = v
}

function setupConsole(): void {
  q('#events').innerHTML = Object.entries(d.events)
    .map(
      ([group, evs]) =>
        `<div class="group"><div class="group-title">${esc(group)}</div><div class="evs">${Object.entries(
          evs,
        )
          .map(
            ([name, s]) =>
              `<button type="button" class="ev" data-ev="${esc(name)}"><code>${esc(name)}</code><span>${esc(s.say)}</span></button>`,
          )
          .join('')}</div></div>`,
    )
    .join('')
  const emits = new Set(data.emits)
  q('#actions').innerHTML = Object.entries(data.actions)
    .map(
      ([name, line]) =>
        `<li data-action="${esc(name)}"><code>${esc(name)}<span class="kind">${emits.has(name) ? 'emitted' : 'action'}</span></code><span>${esc(line)}</span></li>`,
    )
    .join('')
}

function flashActions(e: Entry): void {
  const names = new Set([...e.actions, ...e.emitted.map(x => x.split('(')[0])])
  for (const li of qa('[data-action]', q('#actions'))) {
    li.classList.remove('is-fired')
    if (!names.has(li.dataset.action!)) continue
    void li.offsetWidth
    li.classList.add('is-fired')
  }
}

/** The transitions of a log entry, or the line that says that there is none. */
function edgesHtml(e: Entry): string {
  if (!e.edges.length)
    return `<p class="none">No transition: no state that is on now handles ${esc(e.label.split('(')[0])}.</p>`
  const items = e.edges.map(
    t =>
      `<li><code>${esc(t.source)}</code> → <code>${esc(t.target ?? t.source)}</code> <span class="why">${esc(data.reasons[`${t.event}@${t.source}`] ?? '')}</span></li>`,
  )
  return `<ul>${items.join('')}</ul>`
}

/** The actions and the emits of a log entry, each with what the app does. */
function actsHtml(e: Entry): string {
  const acts = [
    ...e.actions.map(a => [a, data.actions[a] ?? '']),
    ...e.emitted.map(x => [x, data.actions[x.split('(')[0]] ?? '']),
  ]
  if (!acts.length) return ''
  return `<ul class="act">${acts.map(([a, why]) => `<li><code>${esc(a)}</code> ${esc(why)}</li>`).join('')}</ul>`
}

function drawLog(): void {
  q('#log-list').innerHTML = log
    .slice(0, 60)
    .map(e => {
      const changes = e.changes.length
        ? `<p>${e.changes.map(([k, a, b]) => `${esc(k)}: ${esc(a)} → <strong>${esc(b)}</strong>`).join(' · ')}</p>`
        : ''
      return `<li class="entry"><div class="entry-head"><code>${esc(e.label)}</code><span class="origin">${esc(e.origin)}</span></div>${e.error ? `<p class="err">${esc(e.error)}</p>` : ''}${edgesHtml(e)}${changes}${actsHtml(e)}</li>`
    })
    .join('')
}

function render(v = view(), flash = false): void {
  const on = activePaths()
  drawUi(on)
  drawNow(v, flash)
  for (const b of qa('.ev', q('#events'))) b.classList.toggle('cannot', !can(b.dataset.ev!))
  drawChart(on, flash)
  drawXmlState(on)
  drawLog()
  if (noted !== undefined) showNote(noted)
  drawTour()
}

// ------------------------------------------------------------------ walkthroughs
const tours = d.tours ?? []
let tour: number | undefined
let at = 0
function playTo(n: number): void {
  boot()
  log = []
  render()
  const t = tours[tour!]
  for (const step of t.steps.slice(0, n + 1)) apply(step)
  at = n
  render()
}
function apply(step: TourStep): void {
  Object.assign(input, step.input ?? {})
  if (step.send) send(step.send, step.args, 'tour')
}
function drawTour(): void {
  const box = q('#tour')
  for (const c of qa('[data-tour]'))
    c.setAttribute('aria-pressed', String(Number(c.dataset.tour) === tour))
  if (tour === undefined) return void (box.hidden = true)
  const t = tours[tour]
  const step = t.steps[at]
  box.hidden = false
  q('#tour-count').textContent = `${at + 1} / ${t.steps.length}`
  q('#tour-say').textContent = step.say
  const on = activePaths()
  const emitted = new Set((log[0]?.emitted ?? []).map(x => x.split('(')[0]))
  q('#tour-expect').innerHTML = [
    ...Object.entries(step.expect ?? {}).map(([r, v]) => {
      const ok = on.has(r ? `${r}.${v}` : v)
      return `<span class="${ok ? 'pass' : 'fail'}">${ok ? '✓' : '✗'} ${esc(r || data.name)} is ${esc(v)}</span>`
    }),
    ...(step.emits ?? []).map(
      e =>
        `<span class="${emitted.has(e) ? 'pass' : 'fail'}">${emitted.has(e) ? '✓' : '✗'} emits ${esc(e)}</span>`,
    ),
  ].join('')
  q<HTMLButtonElement>('#tour-back').disabled = at === 0
  q<HTMLButtonElement>('#tour-next').disabled = at === t.steps.length - 1
}

// ------------------------------------------------------------------ wiring
q('#tours').insertAdjacentHTML(
  'beforeend',
  tours
    .map(
      (t, i) =>
        `<button type="button" class="chip" data-tour="${i}" aria-pressed="false">${esc(t.name)}</button>`,
    )
    .join(''),
)
document.addEventListener('click', e => {
  const t = e.target as Element
  const ev = t.closest<HTMLElement>('.ev[data-ev]')
  if (ev) return send(ev.dataset.ev!, undefined, 'console')
  const chip = t.closest<HTMLElement>('[data-tour]')
  if (chip) {
    tour = Number(chip.dataset.tour)
    return playTo(0)
  }
  if (t.closest('[data-close-note]')) {
    noted = undefined
    return showNote('\u0000')
  }
  const tabBtn = t.closest<HTMLElement>('[data-tab]')
  if (tabBtn) return showTab(tabBtn.dataset.tab!)
  const line = t.closest<HTMLElement>('.ln[data-xml-state]')
  if (line) return showNote(line.dataset.xmlState!)
})
q('#events').addEventListener('pointerover', e => {
  const b = (e.target as Element).closest<HTMLElement>('.ev')
  preview(b ? chartEvents(b.dataset.ev!) : [])
})
q('#events').addEventListener('pointerleave', () => preview([]))
chart.addEventListener('click', e => {
  const g = (e.target as Element).closest<SVGGElement>('[data-state]')
  showNote(g ? g.dataset.state! : '')
})
q('#tour-next').addEventListener('click', () => playTo(at + 1))
q('#tour-back').addEventListener('click', () => playTo(at - 1))
q('#tour-close').addEventListener('click', () => {
  tour = undefined
  drawTour()
})
q('#reset').addEventListener('click', () => {
  tour = undefined
  boot()
  log = []
  render()
})
q('#show-xml').addEventListener('click', () => {
  showTab('xml')
  q('#machine').scrollIntoView({ behavior: 'smooth', block: 'start' })
})
q('#copy').addEventListener('click', async () => {
  const text = targets.get(tab)?.source ?? data.scxml
  const btn = q<HTMLButtonElement>('#copy')
  try {
    await navigator.clipboard.writeText(text)
    btn.textContent = 'Copied'
  } catch {
    const sel = getSelection()
    sel?.selectAllChildren(q(targets.has(tab) ? '#target' : '#xml'))
    btn.textContent = 'Selected: press ⌘C'
  }
  setTimeout(() => (btn.textContent = 'Copy'), 1600)
})
q('#zoom-in').addEventListener('click', () => setZoom(zoom + 0.1))
q('#zoom-out').addEventListener('click', () => setZoom(zoom - 0.1))
q('#zoom-fit').addEventListener('click', () =>
  setZoom(Math.min(chart.clientWidth / natural.w, chart.clientHeight / natural.h)),
)

// ------------------------------------------------------------------ the theme
/** The viewer's theme: the saved one, else the one of the OS. Storage can be off; the page works without it. */
const themeKey = 'switchyard-design-theme'
const systemDark = matchMedia('(prefers-color-scheme: dark)')
const isDark = () =>
  (document.documentElement.dataset.theme ?? (systemDark.matches ? 'dark' : 'light')) === 'dark'
try {
  const saved = localStorage.getItem(themeKey)
  if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved
} catch {
  // No storage: the OS theme applies.
}
// The label of a skillsaw page: the theme that a click gives.
const themeButton = q('#theme')
const themeLabel = () => {
  themeButton.textContent = isDark() ? '☀ Light' : '☾ Dark'
  themeButton.setAttribute('aria-label', isDark() ? 'Switch to light mode' : 'Switch to dark mode')
}
systemDark.addEventListener('change', themeLabel)
themeLabel()
themeButton.addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark'
  document.documentElement.dataset.theme = next
  themeLabel()
  try {
    localStorage.setItem(themeKey, next)
  } catch {
    // No storage: the choice lasts for this visit.
  }
})

drawXml()

// ------------------------------------------------------------------ links into the page
// `#tab=xml` opens a view. `#tab=drizzle&embed=machine` shows the Machine section alone, for a
// frame in a document.
const params = new URLSearchParams(location.hash.slice(1))
const linked = params.get('tab')
if (params.get('embed') === 'machine') document.documentElement.classList.add('sd-embed')
setupConsole()
setupInputs()
wireUi()
boot()
d.setup?.(ctx)
setZoom(zoom)
render()
if (linked && (linked === 'chart' || linked === 'xml' || targets.has(linked))) showTab(linked)
