// @vitest-environment jsdom
import { configure } from '@harnessed-ts/core'
import { dom } from '@harnessed-ts/dom'
import '@harnessed-ts/should/register'
import {
  after,
  always,
  invoke,
  Machine,
  manualClock,
  State,
  transition,
  waitFor,
} from '@switchyard-ts/core'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { defineDiagramElement, mountDiagram, type SwitchyardDiagram } from '../src/viewer.js'
import { DiagramHarness } from './diagram-harness.js'
import { Fetch, FetchState } from './fixtures.js'

// `testId('state')` finds `[data-state]`, the markup of the diagram.
configure({ testIdAttribute: 'data-*' })

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

/** A host in the page, with the `data-diagram` id of the harness. */
function host<E extends HTMLElement>(el: E): E {
  el.dataset['diagram'] = ''
  document.body.append(el)
  return el
}

/** A fetch that stays in `loading`: the harness reads after the load of `Fetch` settles. */
class PendingFetch extends Fetch {
  override load() {
    return new Promise<void>(() => {})
  }
}

const diagram = () => new DiagramHarness(dom({ user: userEvent.setup() }))

it('marks the active states and follows transitions', async () => {
  const m = new PendingFetch()
  const off = await mountDiagram(host(document.createElement('div')), m)
  await diagram().active.should.eql(['idle'])
  m.fetch('/user')
  await diagram().active.should.eql(['loading', 'loading.first'])
  off()
  m.stall()
  await diagram().active.should.eql(['loading', 'loading.first'])
})

it('flashes the transition taken', async () => {
  const m = new Fetch()
  await mountDiagram(host(document.createElement('div')), m)
  // After the layout: ELK's own scheduling uses setTimeout.
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  m.fetch('/user')
  await diagram().taken.should.equal('fetch')
  vi.advanceTimersByTime(600)
  await diagram().taken.should.be.undefined()
})

/** Two transitions go from `loading` to `failed`: the delay and the error of `load`. */
class SlowFetch extends PendingFetch {
  static override clock = manualClock()
}

it('flashes the transition of the event, not a different one between the same states', async () => {
  const m = new SlowFetch()
  await mountDiagram(host(document.createElement('div')), m)
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  m.fetch('/user')
  vi.advanceTimersByTime(600)
  SlowFetch.clock.advance(5000)
  await diagram().taken.should.equal('after 5000ms')
})

it('flashes the transition of a failed invoke', async () => {
  let fail = () => {}
  class FailingFetch extends Fetch {
    override load() {
      return new Promise<void>((_resolve, reject) => (fail = () => reject(new Error('offline'))))
    }
  }
  const m = new FailingFetch()
  await mountDiagram(host(document.createElement('div')), m)
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  m.fetch('/user')
  vi.advanceTimersByTime(600)
  fail()
  await waitFor(m, () => m.matches(FetchState.Failed))
  await diagram().taken.should.equal('error: load')
})

it('flashes the transition of a finished invoke and of a named delay', async () => {
  const clock = manualClock()
  class Light extends State {
    declare private readonly brand: never
    static Red = Light.of('red')
    static Green = Light.of('green')
  }
  class Signal extends Machine<Light> {
    static override clock = clock
    get redFor() {
      return 100
    }
    @transition({ from: Light.Red, to: Light.Green }) go() {}
    @after('redFor', { from: Light.Red, to: Light.Green }) turn() {}
    @transition({ from: Light.Green, to: Light.Red }) back() {}
    @invoke(Light.Green, { onDone: Light.Red }) async drive() {}
  }
  const m = new Signal()
  await mountDiagram(host(document.createElement('div')), m)
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  clock.advance(100)
  await waitFor(m, () => m.matches(Light.Red))
  await diagram().allTaken.should.eql(['after redFor', 'done: drive'])
})

it('flashes an eventless transition', async () => {
  class Step extends State {
    declare private readonly brand: never
    static One = Step.of('one')
    static Two = Step.of('two')
    static Three = Step.of('three')
  }
  class Steps extends Machine<Step> {
    @transition({ from: Step.One, to: Step.Two }) go() {}
    @transition({ from: Step.Two, to: Step.Three }) skip() {}
    @always({ from: Step.Two, to: Step.Three }) settle() {}
  }
  const m = new Steps()
  await mountDiagram(host(document.createElement('div')), m)
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  m.go()
  await diagram().allTaken.should.eql(['go', 'always'])
})

/** From `Idle`, `go` enters `Ready`. A machine adds its own transitions from `Ready` to `Failed`. */
class Job extends State {
  declare private readonly brand: never
  static Idle = Job.of('idle')
  static Ready = Job.of('ready')
  static Failed = Job.of('failed')
}
abstract class Work extends Machine<Job> {
  @transition({ from: Job.Idle, to: Job.Ready }) go() {}
  get broken() {
    return false
  }
}

/** The edges that flash after `events`, in document order. */
async function taken(m: Machine<unknown>, ...events: string[]) {
  await mountDiagram(host(document.createElement('div')), m)
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  for (const event of events) m.send(event)
  return diagram().allTaken()
}

it('flashes the transition whose event descriptor matches the event', async () => {
  class Descriptors extends Work {
    @always({ from: Job.Ready, to: Job.Failed, guard: 'broken' }) check() {}
    @transition({ event: 'err.*', from: Job.Ready, to: Job.Failed }) onErr() {}
    @transition({ event: 'halt abort.now', from: Job.Ready, to: Job.Failed }) onHalt() {}
    @transition({ event: '*', from: Job.Ready, to: Job.Failed }) onAny() {}
  }
  for (const [event, edge] of [
    ['err.disk', 'err.*'],
    ['err', 'err.*'],
    ['abort.now', 'halt abort.now'],
    ['error', '*'],
  ] as const) {
    expect(await taken(new Descriptors(), 'go', event), event).toEqual(['go', edge])
    vi.useRealTimers()
    document.body.replaceChildren()
  }
})

it('flashes the first transition that matches, as the interpreter selects it', async () => {
  class Order extends Work {
    @transition({ event: '*', from: Job.Ready, to: Job.Failed }) onAny() {}
    @transition({ event: 'err', from: Job.Ready, to: Job.Failed }) onErr() {}
  }
  expect(await taken(new Order(), 'go', 'err')).toEqual(['go', '*'])
})

it('flashes `always` when an event of the same name or a wildcard goes between the same states', async () => {
  class Eventless extends Work {
    @transition({ event: '*', from: Job.Ready, to: Job.Failed }) onAny() {}
    @always({ from: Job.Ready, to: Job.Failed }) settle() {}
  }
  expect(await taken(new Eventless(), 'go')).toEqual(['go', 'always'])
  vi.useRealTimers()
  document.body.replaceChildren()

  class SameEvent extends Machine<Job> {
    @transition({ from: [Job.Idle], to: Job.Ready }) go() {}
    @transition({ event: 'go', from: Job.Ready, to: Job.Failed }) again() {}
    @always({ from: Job.Ready, to: Job.Failed }) settle() {}
  }
  expect(await taken(new SameEvent(), 'go')).toEqual(['go', 'always'])
})

it('does not read the name of a delay or an actor as an event descriptor', async () => {
  class Named extends Work {
    @invoke(Job.Ready, { onDone: Job.Failed }) load() {
      return new Promise<void>(() => {})
    }
    @transition({ event: 'load', from: Job.Ready, to: Job.Failed }) reload() {}
  }
  expect(await taken(new Named(), 'go', 'load')).toEqual(['go', 'load'])
})

it('flashes the transition of a state whose name has a quote or a backslash', async () => {
  class Odd extends State {
    declare private readonly brand: never
    static Quote = Odd.of('the "first"')
    static Slash = Odd.of('a\\b')
  }
  class Names extends Machine<Odd> {
    @transition({ from: Odd.Quote, to: Odd.Slash }) go() {}
    @transition({ from: Odd.Slash, to: Odd.Quote }) back() {}
  }
  expect(await taken(new Names(), 'go', 'back')).toEqual(['go', 'back'])
})

it('tells a delay in milliseconds from a delay with digits in its name', async () => {
  const clock = manualClock()
  class Delays extends Work {
    static override clock = clock
    shortest = ''
    get wait2() {
      return this.shortest === 'wait2' ? 50 : 900
    }
    get '3rdTry'() {
      return this.shortest === '3rdTry' ? 50 : 900
    }
    @transition({ event: 'stop', from: Job.Ready, to: Job.Failed }) onStop() {}
    @after(100, { from: Job.Ready, to: Job.Failed }) inMs() {}
    @after('wait2', { from: Job.Ready, to: Job.Failed }) named() {}
    @after('3rdTry', { from: Job.Ready, to: Job.Failed }) third() {}
  }
  for (const [shortest, edge] of [
    ['', 'after 100ms'],
    ['wait2', 'after wait2'],
    ['3rdTry', 'after 3rdTry'],
  ] as const) {
    await taken(Object.assign(new Delays(), { shortest }), 'go')
    clock.advance(100)
    expect(await diagram().allTaken(), edge).toEqual(['go', edge])
    vi.useRealTimers()
    document.body.replaceChildren()
  }
})

it('matches an event descriptor by its full name, also when it has the word `after`', async () => {
  class Words extends Work {
    @transition({ event: 'err', from: Job.Ready, to: Job.Failed }) onErr() {}
    @transition({ event: 'before after later', from: Job.Ready, to: Job.Failed }) onTime() {}
    @transition({ event: 'error', from: Job.Ready, to: Job.Failed }) onError() {}
  }
  for (const [event, edge] of [
    ['later', 'before after later'],
    ['error', 'error'],
  ] as const) {
    expect(await taken(new Words(), 'go', event), event).toEqual(['go', edge])
    vi.useRealTimers()
    document.body.replaceChildren()
  }
})

it('flashes no transition after it stops', async () => {
  const m = new PendingFetch()
  const off = await mountDiagram(host(document.createElement('div')), m)
  off()
  m.fetch('/user')
  await diagram().allTaken.should.eql([])
})

it('does not stop the machine when the page removes the drawing', async () => {
  const el = host(document.createElement('div'))
  const m = new PendingFetch()
  await mountDiagram(el, m)
  el.replaceChildren()
  m.fetch('/user')
  expect(m.matches(FetchState.Loading)).toBe(true)
})

it('keeps the flash of a transition that is taken again', async () => {
  class Knob extends State {
    declare private readonly brand: never
    static Set = Knob.of('set')
  }
  class Dial extends Machine<Knob> {
    @transition({ from: Knob.Set, to: Knob.Set }) turn() {}
  }
  const m = new Dial()
  await mountDiagram(host(document.createElement('div')), m)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  m.turn()
  vi.advanceTimersByTime(400)
  m.turn()
  vi.advanceTimersByTime(400)
  await diagram().taken.should.equal('turn')
  vi.advanceTimersByTime(200)
  await diagram().taken.should.be.undefined()
})

it('<switchyard-diagram> draws the machine assigned to it', async () => {
  defineDiagramElement()
  const el = host(document.createElement('switchyard-diagram') as SwitchyardDiagram)
  el.machine = new Fetch()
  await diagram().drawn()
  await diagram().active.should.eql(['idle'])
})

it('<switchyard-diagram> follows the machine again after a move in the page', async () => {
  defineDiagramElement()
  const el = host(document.createElement('switchyard-diagram') as SwitchyardDiagram)
  const m = new PendingFetch()
  el.machine = m
  await diagram().drawn()
  document.body.append(el)
  await Promise.resolve()
  m.fetch('/user')
  await vi.waitFor(() => diagram().active.should.eql(['loading', 'loading.first']))
})

it('<switchyard-diagram> follows a machine one time when it gets the machine first', async () => {
  defineDiagramElement()
  const el = document.createElement('switchyard-diagram') as SwitchyardDiagram
  const m = new PendingFetch()
  const subscribe = vi.spyOn(m, 'subscribe')
  el.machine = m
  host(el)
  // Layouts end in the order that they start, so a second draw of `el` is over after this one.
  await mountDiagram(document.createElement('div'), new PendingFetch())
  expect(subscribe).toHaveBeenCalledTimes(1)
})

it('<switchyard-diagram> stops when it leaves the page', async () => {
  defineDiagramElement()
  const el = host(document.createElement('switchyard-diagram') as SwitchyardDiagram)
  const m = new PendingFetch()
  el.machine = m
  await diagram().drawn()
  el.remove()
  await Promise.resolve()
  m.fetch('/user')
  expect(el.querySelector('[data-state=loading]')!.classList.contains('sy-active')).toBe(false)
})

it('<switchyard-diagram> stops following a machine when it gets a different one', async () => {
  defineDiagramElement()
  const el = host(document.createElement('switchyard-diagram') as SwitchyardDiagram)
  const first = new PendingFetch()
  el.machine = first
  await diagram().drawn()
  el.machine = new PendingFetch()
  // Layouts end in the order that they start, so the second draw of `el` is over after this one.
  await mountDiagram(document.createElement('div'), new PendingFetch())
  first.fetch('/user')
  await diagram().active.should.eql(['idle'])
  await diagram().allTaken.should.eql([])
})

it('<switchyard-diagram> can leave the page before it gets a machine', () => {
  defineDiagramElement()
  const onError = vi.fn((e: ErrorEvent) => e.preventDefault())
  window.addEventListener('error', onError)
  host(document.createElement('switchyard-diagram')).remove()
  window.removeEventListener('error', onError)
  expect(onError).not.toHaveBeenCalled()
})
