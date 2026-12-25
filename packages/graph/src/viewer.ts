// The live diagram: renders a machine's SVG, marks the active states, and flashes each
// transition as it is taken. Browser-only, hence its own entrypoint.
import type { Machine } from '@switchyard-ts/core'
import { toGraph, type MachineClass } from './graph.js'
import { toSvg } from './svg.js'

// Inside a quoted attribute selector only `"` and `\` need escaping.
const attr = (value: string) => value.replace(/["\\]/g, '\\$&')

/** Every active path: the snapshot's leaves and all their ancestors. */
function activePaths(machine: Machine<unknown>): Set<string> {
  const out = new Set<string>()
  for (const leaf of machine.snapshot().configuration) {
    const parts = leaf.split('.')
    parts.forEach((_, i) => out.add(parts.slice(0, i + 1).join('.')))
  }
  return out
}

/** The `data-event` of a runtime event: the diagram names delays and actors in its own way. */
function edgeEvent(type: string): string {
  const [, kind, name] =
    /^xstate\.(after\.(?=[^.]+\.)|done\.actor\.|error\.actor\.)(.+)$/.exec(type) ?? []
  if (kind === 'done.actor.') return `done: ${name}`
  if (kind === 'error.actor.') return `error: ${name}`
  if (!kind) return type
  const delay = name!.slice(0, name!.indexOf('.'))
  return /^\d+$/.test(delay) ? `after ${delay}ms` : `after ${delay}`
}

/** The names that the diagram gives to delays and actors. They are not event descriptors. */
const OWN_NAME = /^(after|done:|error:) /

/** True when `descriptors` match `type`, as the interpreter matches the keys of `on`. */
const describes = (descriptors: string, type: string) =>
  descriptors.split(/\s+/).some(d => {
    if (d === '*' || d === type) return true
    return d.endsWith('.*') && `${type}.`.startsWith(d.slice(0, -1))
  })

/**
 * The edge of a transition. `event` is the event that selected it, or undefined for an eventless
 * transition, which has the edge `always`. As in the interpreter, the first match is the one.
 */
function edgeOf(
  host: Element,
  source: string,
  target: string,
  event: string | undefined,
): Element | undefined {
  const between = `[data-source="${attr(source)}"][data-target="${attr(target)}"]`
  const edges = [...host.querySelectorAll<SVGElement>(between)]
  const named = (test: (name: string) => boolean) => edges.find(e => test(e.dataset['event']!))
  const selected =
    event === undefined
      ? undefined
      : named(name => name === edgeEvent(event) || (!OWN_NAME.test(name) && describes(name, event)))
  return selected ?? named(name => name === 'always') ?? edges[0]
}

/** Draws `machine` into `host` and keeps it live. Resolves to a function that stops updating. */
export async function mountDiagram(host: Element, machine: Machine<unknown>): Promise<() => void> {
  host.innerHTML = await toSvg(toGraph(machine.constructor as unknown as MachineClass))
  const sync = () => {
    const active = activePaths(machine)
    for (const el of host.querySelectorAll<SVGElement>('[data-state]'))
      el.classList.toggle('sy-active', active.has(el.dataset['state']!))
  }
  const flashes = new Map<Element, ReturnType<typeof setTimeout>>()
  const offSubscribe = machine.subscribe(sync)
  // An event selects the transitions of its first microstep only. The next ones are eventless.
  let event: string | undefined
  const offInspect = machine.inspect(e => {
    if (e.type === '@xstate.event') event = e.event.type
    if (e.type !== '@xstate.microstep') return
    const selector = event
    event = undefined
    for (const t of e.transitions) {
      const target = t.targets[0] ?? t.source
      const edge = edgeOf(host, t.source, target, selector)
      if (!edge) continue
      edge.classList.add('sy-taken')
      clearTimeout(flashes.get(edge))
      flashes.set(
        edge,
        setTimeout(() => edge.classList.remove('sy-taken'), 600),
      )
    }
  })
  sync()
  return () => {
    offSubscribe()
    offInspect()
  }
}

/** `<switchyard-diagram>`: set its `machine` property to draw and follow a machine. */
export class SwitchyardDiagram extends HTMLElement {
  #machine?: Machine<unknown>
  #off?: Promise<() => void> | undefined

  /** Draws this machine, replacing any drawn before, and follows its state. */
  set machine(machine: Machine<unknown>) {
    void this.#off?.then(off => off())
    this.#machine = machine
    this.#off = mountDiagram(this, machine)
  }

  /** Follows the machine again when the element comes back, for example after a move. */
  connectedCallback() {
    if (this.#machine && !this.#off) this.machine = this.#machine
  }

  /** Stops following the machine when the element leaves the document. */
  disconnectedCallback() {
    void this.#off?.then(off => off())
    this.#off = undefined
  }
}

/** Registers {@link SwitchyardDiagram} as a custom element, once, under `name`. */
export function defineDiagramElement(name = 'switchyard-diagram'): void {
  if (!customElements.get(name)) customElements.define(name, SwitchyardDiagram)
}

declare global {
  interface HTMLElementTagNameMap {
    'switchyard-diagram': SwitchyardDiagram
  }
}
