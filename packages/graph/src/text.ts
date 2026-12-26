// Text renderers: Mermaid (renders in GitHub READMEs and PRs) and Graphviz DOT.
import {
  historyLabel,
  type ActorNode,
  type Graph,
  type GraphState,
  type MachineInterface,
} from './graph.js'

const mid = (id: string) => (id ? id.replace(/\W/g, '_') : 'root')

/** Gives each path an id of word characters. Two paths never get the same id. */
function uniqueIds(): (path: string) => string {
  const ids = new Map<string, string>()
  const used = new Set<string>()
  return path => {
    const known = ids.get(path)
    if (known !== undefined) return known
    const base = mid(path)
    let id = base
    for (let n = 2; used.has(id); n++) id = `${base}_${n}`
    used.add(id)
    ids.set(path, id)
    return id
  }
}

/** A DOT id. A keyword, or an id that starts with a digit, needs quotation marks. */
const dotId = (id: string) =>
  /^(?:\d|(?:node|edge|graph|digraph|subgraph|strict)$)/i.test(id) ? `"${id}"` : id

const quote = (s: string) => s.replace(/"/g, "'")

/** A Mermaid `stateDiagram-v2`. */
export function toMermaid(graph: Graph): string {
  const lines = ['stateDiagram-v2']
  const idOf = uniqueIds()
  const pad = (depth: number) => '  '.repeat(depth)

  const body = (s: GraphState, depth: number) => {
    if (s.initial) lines.push(`${pad(depth)}[*] --> ${idOf(s.initial)}`)
    s.children.forEach((c, i) => {
      if (s.type === 'parallel' && i > 0) lines.push(`${pad(depth)}--`)
      declare(c, depth)
    })
  }

  const declare = (s: GraphState, depth: number) => {
    const label = s.type === 'history' ? historyLabel(s) : s.key
    if (s.children.some(c => c.type !== 'history') || s.type === 'parallel') {
      lines.push(`${pad(depth)}state "${quote(label)}" as ${idOf(s.id)} {`)
      body(s, depth + 1)
      lines.push(`${pad(depth)}}`)
    } else {
      lines.push(`${pad(depth)}state "${quote(label)}" as ${idOf(s.id)}`)
      for (const h of s.children) declare(h, depth)
    }
    if (s.type === 'final') lines.push(`${pad(depth)}${idOf(s.id)} --> [*]`)
  }

  // Mermaid only allows `--` region separators inside a composite state, so a parallel root
  // is drawn as one.
  if (graph.root.type === 'parallel') declare({ ...graph.root, key: graph.name }, 1)
  else body(graph.root, 1)

  // A transition with no source state is handled in every state: drawn from "any state".
  const from = (id: string) => (id ? idOf(id) : '__any')
  if (graph.transitions.some(t => !t.source)) lines.push('  state "any state" as __any')
  for (const t of graph.transitions)
    lines.push(`  ${from(t.source)} --> ${from(t.target ?? t.source)} : ${quote(t.label)}`)
  return `${lines.join('\n')}\n`
}

/** The first lines of a cluster: its label, its anchor and its initial marker. */
function clusterHead(s: GraphState, idOf: (path: string) => string): string[] {
  const id = idOf(s.id)
  const head = [
    `subgraph cluster_${id} {`,
    `  label="${quote(s.key)}"; style=${s.type === 'parallel' ? 'dashed' : 'rounded'};`,
    // An invisible anchor: edges point at it and are clipped to the cluster (lhead/ltail).
    `  ${dotId(id)} [shape=point, style=invis];`,
  ]
  if (!s.initial) return head
  const start = dotId(`${id}__start`)
  return [
    ...head,
    `  ${start} [shape=point, width=0.1];`,
    `  ${start} -> ${dotId(idOf(s.initial))};`,
  ]
}

function leafAttrs(s: GraphState): string {
  if (s.type === 'history') return `shape=circle, label="${historyLabel(s)}"`
  return `label="${quote(s.key)}"${s.type === 'final' ? ', peripheries=2' : ''}`
}

/** Graphviz DOT. Compound states are clusters; edges to them meet the cluster's border. */
export function toDot(graph: Graph): string {
  const lines = [
    `digraph "${quote(graph.name)}" {`,
    '  compound=true; rankdir=LR;',
    '  node [shape=box, style=rounded, fontname="Helvetica"];',
    '  edge [fontname="Helvetica", fontsize=10];',
  ]
  const clusters = new Set<string>()
  const idOf = uniqueIds()

  const declare = (s: GraphState, depth: number) => {
    const pad = '  '.repeat(depth)
    if (s.children.length && s.type !== 'history') {
      clusters.add(s.id)
      lines.push(...clusterHead(s, idOf).map(line => `${pad}${line}`))
      s.children.forEach(c => declare(c, depth + 1))
      lines.push(`${pad}}`)
      return
    }
    lines.push(`${pad}${dotId(idOf(s.id))} [${leafAttrs(s)}];`)
  }

  if (graph.root.initial) {
    lines.push('  __start [shape=point, width=0.15];')
    lines.push(`  __start -> ${dotId(idOf(graph.root.initial))};`)
  }
  graph.root.children.forEach(c => declare(c, 1))
  // Transitions with no source state are handled in every state.
  if (graph.transitions.some(t => !t.source))
    lines.push('  __any [shape=plaintext, label="any state"];')
  const node = (id: string) => (id ? dotId(idOf(id)) : '__any')
  for (const t of graph.transitions) {
    const target = t.target ?? t.source
    const attrs = [`label="${quote(t.label)}"`]
    if (clusters.has(t.source)) attrs.push(`ltail=cluster_${idOf(t.source)}`)
    if (clusters.has(target)) attrs.push(`lhead=cluster_${idOf(target)}`)
    lines.push(`  ${node(t.source)} -> ${node(target)} [${attrs.join(', ')}];`)
  }
  lines.push('}')
  return `${lines.join('\n')}\n`
}

/**
 * The interface view as a Mermaid class diagram. `signatures` (method name → parameter list,
 * as the CLI reads them from source) adds payload types to the events.
 */
export function interfaceToMermaid(
  iface: MachineInterface,
  signatures: Record<string, string> = {},
): string {
  const lines = ['classDiagram', `  class ${mid(iface.name)} {`, '    <<machine>>']
  for (const e of iface.events)
    lines.push(`    +${e.name}${signatures[e.name] ?? '()'} ${e.from.join(', ')}`)
  for (const g of iface.guards) lines.push(`    -guard ${g.replace(/\s+/g, '')}`)
  for (const a of iface.actions) lines.push(`    #${a.name}() ${a.on}`)
  for (const i of iface.invokes) lines.push(`    #invoke ${i.id}`)
  lines.push('  }')
  return `${lines.join('\n')}\n`
}

/** The actor tree as a Mermaid flowchart. */
export function topologyToMermaid(root: ActorNode): string {
  const lines = ['flowchart LR']
  const idOf = uniqueIds()
  const visit = (n: ActorNode, path: string) => {
    lines.push(
      `  ${idOf(path)}["${quote(`${n.id}: ${n.machine}`)}<br/>${quote(n.configuration.join(', '))}"]`,
    )
    for (const c of n.children) {
      // An actor id can contain a dot, so a dot cannot separate the ids.
      const childPath = `${path}\0${c.id}`
      visit(c, childPath)
      lines.push(`  ${idOf(path)} --> ${idOf(childPath)}`)
    }
  }
  visit(root, 'actor')
  return `${lines.join('\n')}\n`
}
