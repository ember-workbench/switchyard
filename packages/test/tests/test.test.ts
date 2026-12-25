import { after, always, history, Machine, region, State, transition } from '@switchyard-ts/core'
import { describe, expect, it, vi } from 'vitest'
import {
  coverage,
  exposeMachine,
  matchers,
  recordTrace,
  TRACES,
  setupMachineAssertions,
  type SwitchyardMatchers,
  shortestPaths,
  simplePaths,
  useManualClock,
} from '../src/index.js'

class Attempt extends State {
  declare private readonly brand: never
  static First = Attempt.of('first')
  static Retrying = Attempt.of('retrying')
}

class FetchState extends State<Attempt> {
  declare private readonly brand: never
  static Idle = FetchState.of('idle')
  static Loading = FetchState.of('loading', { children: Attempt, history: 'shallow' })
  static Failed = FetchState.of('failed')
  static Done = FetchState.of('done')
  static TimedOut = FetchState.of('timedOut')
}

class Fetch extends Machine<FetchState> {
  retries = 0
  data?: string

  get hasRetriesLeft() {
    return this.retries < 1
  }

  @transition({ from: FetchState.Idle, to: FetchState.Loading })
  fetch() {}

  @transition({ from: Attempt.First, to: Attempt.Retrying })
  stall() {}

  @transition({ from: FetchState.Loading, to: FetchState.Done })
  resolve(data: string) {
    this.data = data
  }

  @transition({ from: FetchState.Loading, to: FetchState.Failed })
  reject() {}

  @transition({ from: FetchState.Failed, to: history(FetchState.Loading), guard: 'hasRetriesLeft' })
  retry() {
    this.retries++
  }

  @after(1000, { from: FetchState.Loading, to: FetchState.TimedOut })
  timeout() {}
}

const show = (p: { state: string[]; steps: { event: string }[] }) =>
  `${p.steps.map(s => s.event).join(' → ') || '(start)'} ⇒ ${p.state.join(',')}`

describe('shortestPaths', () => {
  it('reaches every state by the fewest events, guards and context included', () => {
    const paths = shortestPaths(() => new Fetch(), {
      events: ['fetch', 'stall', { type: 'resolve', args: ['data'] }, 'reject', 'retry'],
    })
    expect(paths.map(show)).toEqual([
      '(start) ⇒ idle',
      'fetch ⇒ loading.first',
      'fetch → stall ⇒ loading.retrying',
      'fetch → resolve ⇒ done',
      'fetch → reject ⇒ failed',
    ])
  })

  it('finds the events itself when none are given', () => {
    const paths = shortestPaths(() => new Fetch())
    expect(paths.map(p => p.state.join(','))).toContain('loading.retrying')
    expect(paths.some(p => p.steps.some(s => s.event === 'timeout'))).toBe(false)
  })
})

describe('simplePaths', () => {
  it('lists every path that does not revisit a state', () => {
    const paths = simplePaths(() => new Fetch(), { events: ['fetch', 'stall', 'reject', 'retry'] })
    expect(paths.filter(p => p.state.join() === 'failed').map(show)).toEqual([
      'fetch → stall → reject ⇒ failed',
      'fetch → reject ⇒ failed',
    ])
    // retry resumes loading.first or loading.retrying, both already on the path: never simple.
    expect(paths.some(p => p.steps.some(s => s.event === 'retry'))).toBe(false)
  })

  it('stops at the limit', () => {
    const create = () => new Fetch()
    const events = ['fetch', 'stall', 'reject', 'timeout', { type: 'resolve', args: ['x'] }]
    const all = simplePaths(create, { events })
    expect(all.length).toBeGreaterThan(4)
    for (const limit of [0, 1, 2, 4])
      expect(simplePaths(create, { events, limit })).toEqual(all.slice(0, limit))
  })

  it('a key can tell apart states that share a configuration', () => {
    const paths = shortestPaths(() => new Fetch(), {
      events: ['fetch', 'reject', 'retry'],
      key: m => `${m.snapshot().configuration} retries=${(m as Fetch).retries}`,
    })
    expect(paths.map(show)).toContain('fetch → reject → retry ⇒ loading.first')
  })
})

describe('coverage', () => {
  it('reports the states and transitions a run did not reach', () => {
    const cov = coverage(Fetch)
    const m = new Fetch()
    cov.track(m)
    m.fetch()
    m.reject()
    m.retry()
    const report = cov.report()
    expect(report.states.missing).toEqual(['loading.retrying', 'done', 'timedOut'])
    expect(report.transitions.covered).toBe(3)
    expect(report.transitions.missing).toEqual([
      'loading -> done: resolve',
      'loading -> timedOut: after 1000ms / timeout',
      'loading.first -> loading.retrying: stall',
    ])
    expect(String(report)).toMatch(/^states 4\/7, transitions 3\/6/)
  })

  it('counts delayed transitions taken on the clock', () => {
    const clock = useManualClock(Fetch)
    const cov = coverage(Fetch)
    const m = new Fetch()
    cov.track(m)
    m.fetch()
    clock.advance(1000)
    expect(cov.report().transitions.missing).not.toContain(
      'loading -> timedOut: after 1000ms / timeout',
    )
    Fetch.clock = undefined
  })
})

describe('coverage of an event pattern', () => {
  it('counts the transition of each event that the pattern matches', () => {
    class Any extends Machine<FetchState> {
      @transition({ event: 'media.*', from: FetchState.Idle, to: FetchState.Done, guard: 'ok' })
      media() {}
      @transition({ event: '*', from: FetchState.Done, to: FetchState.Idle })
      other() {}
      get ok() {
        return ok
      }
    }
    let ok = false
    const cov = coverage(Any)
    const m = new Any()
    cov.track(m)
    m.send('media.ended')
    expect(cov.report().guards.missing).toEqual(['idle -> done: media.* [ok] / media (allowed)'])
    ok = true
    m.send('media')
    expect(cov.report().transitions.missing).toEqual(['done -> idle: * / other'])
    m.send('anything')
    expect(cov.report().transitions).toEqual({ covered: 2, total: 2, missing: [] })
    expect(cov.report().guards).toEqual({ covered: 2, total: 2, missing: [] })
  })
})

describe('coverage of guards', () => {
  it('counts the branch that a guard allows and the branch that it blocks', () => {
    const cov = coverage(Fetch)
    const m = new Fetch()
    cov.track(m)
    m.fetch()
    m.reject()
    m.retry() // hasRetriesLeft: allowed
    expect(cov.report().guards).toEqual({
      covered: 1,
      total: 2,
      missing: ['failed -> loading.$history: retry [hasRetriesLeft] (blocked)'],
    })
    m.reject()
    m.retry() // no retries left: blocked
    const report = cov.report()
    expect(report.guards).toEqual({ covered: 2, total: 2, missing: [] })
    expect(String(report)).toMatch(/guards 2\/2/)
  })

  it('counts a guard of a transition that each state handles', () => {
    class Reset extends Machine<FetchState> {
      ready = true
      @transition({ from: FetchState.Idle, to: FetchState.Failed }) fail() {}
      @transition({ to: FetchState.Idle, guard: 'ready' }) reset() {}
    }
    Object.defineProperty(Reset.prototype, 'ready', { value: true, writable: true })
    const cov = coverage(Reset)
    const m = new Reset()
    cov.track(m)
    m.fail()
    m.reset()
    expect(cov.report().guards.missing).toEqual(['(root) -> idle: reset [ready] (blocked)'])
    m.ready = false
    m.reset()
    expect(cov.report().guards).toEqual({ covered: 2, total: 2, missing: [] })
  })

  it('does not count the guard of a transition when an earlier transition took the event', () => {
    class Any extends Machine<FetchState> {
      @transition({ from: FetchState.Idle, to: FetchState.Failed }) go() {}
      @transition({ from: FetchState.Failed, to: FetchState.Idle }) reset() {}
      @transition({ event: 'reset', to: FetchState.Done, guard: 'ok' }) finish() {}
      @transition({ event: '*', from: FetchState.Idle, to: FetchState.Done, guard: 'ok' })
      other() {}
      get ok() {
        return calls++ > 9
      }
    }
    let calls = 0
    const cov = coverage(Any)
    const m = new Any()
    cov.track(m)
    m.go()
    m.reset()
    expect(calls).toBe(0)
    expect(cov.report().guards.covered).toBe(0)
    m.send('reset')
    expect(calls).toBe(2)
    expect(cov.report().guards.missing).toEqual([
      '(root) -> done: reset [ok] / finish (allowed)',
      'idle -> done: * [ok] / other (allowed)',
    ])
  })

  it('counts a blocked guard of the root when only one region took the event', () => {
    class Two extends Machine<Record<string, FetchState>> {
      @region(FetchState) accessor left!: FetchState
      @region(FetchState) accessor right!: FetchState
      @transition({ from: FetchState.Idle, to: FetchState.Failed, in: 'left' }) go() {}
      @transition({ event: '*', guard: 'ok' }) other() {}
      get ok() {
        return calls++ > 9
      }
    }
    let calls = 0
    const cov = coverage(Two)
    const m = new Two()
    cov.track(m)
    m.go()
    expect(calls).toBe(1)
    expect(cov.report().guards.covered).toBe(1)
  })

  it('counts the guard of an eventless transition: blocked when the machine rests in its state', () => {
    class Check extends Machine<FetchState> {
      @transition({ from: FetchState.Idle, to: FetchState.Failed }) fail() {}
      @always({ from: FetchState.Failed, to: FetchState.Done, guard: 'lost' }) give() {}
      get lost() {
        return lost
      }
    }
    let lost = true
    const cov = coverage(Check)
    const first = new Check()
    cov.track(first)
    first.fail()
    expect(first.state).toBe(FetchState.Done)
    const label = 'failed -> done: always [lost] / give'
    expect(cov.report().guards.missing).toEqual([`${label} (blocked)`])
    lost = false
    const second = new Check()
    cov.track(second)
    second.fail()
    expect(cov.report().guards).toEqual({ covered: 2, total: 2, missing: [] })
  })

  it('reports an allowed branch that no run took', () => {
    const cov = coverage(Fetch)
    cov.track(new Fetch())
    expect(cov.report().guards.missing).toEqual([
      'failed -> loading.$history: retry [hasRetriesLeft] (allowed)',
      'failed -> loading.$history: retry [hasRetriesLeft] (blocked)',
    ])
  })
})

describe('traces', () => {
  it('gives the same report from a trace as from a tracked machine', () => {
    const m = new Fetch()
    const { trace, stop } = recordTrace(m, 'fetch')
    m.fetch()
    m.reject()
    m.retry()
    stop()
    const fromTrace = coverage(Fetch)
    fromTrace.add(JSON.parse(JSON.stringify(trace)))
    const tracked = coverage(Fetch)
    const again = new Fetch()
    tracked.track(again)
    again.fetch()
    again.reject()
    again.retry()
    expect(fromTrace.report().states).toEqual(tracked.report().states)
    expect(fromTrace.report().transitions).toEqual(tracked.report().transitions)
    expect(fromTrace.report().guards).toEqual(tracked.report().guards)
  })

  it('reads a trace of an older version, with a transition that the machine does not have now', () => {
    const cov = coverage(Fetch)
    cov.add({
      machine: 'Fetch',
      states: [['idle'], ['gone']],
      events: [{ event: 'go', from: ['idle'], taken: [{ source: 'idle', target: 'gone' }] }],
    })
    const report = cov.report()
    expect(report.states.covered).toBe(1)
    expect(report.transitions.covered).toBe(0)
    expect(String(report).split('\n').at(-1)).toBe(
      '  guard branch not run: failed -> loading.$history: retry [hasRetriesLeft] (blocked)',
    )
  })

  it('ignores a trace of another machine', () => {
    const cov = coverage(Fetch)
    const m = new Fetch()
    const { trace } = recordTrace(m, 'other')
    m.fetch()
    cov.add({ ...trace, machine: 'Upload' })
    expect(cov.report().states.covered).toBe(0)
  })
})

describe('exposeMachine', () => {
  it('puts the name and the state on an element, and keeps the trace on globalThis', () => {
    const attrs: Record<string, string> = {}
    const element = { setAttribute: (k: string, v: string) => void (attrs[k] = v) }
    const m = new Fetch()
    const stop = exposeMachine(m, { name: 'fetch', element })
    expect(attrs).toEqual({ 'data-machine': 'fetch', 'data-state': 'idle' })
    m.fetch()
    expect(attrs['data-state']).toBe('loading.first')
    const traces = (globalThis as Record<string, unknown>)[TRACES] as { machine: string }[]
    expect(traces.at(-1)).toMatchObject({ machine: 'Fetch', name: 'fetch' })
    stop()
    m.reject()
    expect(attrs['data-state']).toBe('loading.first')
  })
})

describe('assertions', () => {
  it('toBeIn: a vitest/jest matcher', () => {
    expect.extend(matchers)
    const expectMachine = (m: Fetch) => expect(m) as unknown as SwitchyardMatchers<void>
    const m = new Fetch()
    m.fetch()
    expectMachine(m).toBeIn(Attempt.First)
    expect(() => expectMachine(m).toBeIn(FetchState.Done)).toThrow(
      /expected Fetch to be in done, but it is in loading\.first/,
    )
  })

  it('assert.machineIn: a QUnit assertion', () => {
    const pushResult = vi.fn()
    const assert = setupMachineAssertions({ pushResult })
    const m = new Fetch()
    assert.machineIn(m, FetchState.Idle)
    assert.machineIn(m, FetchState.Done, 'not yet')
    expect(pushResult.mock.calls.map(([r]) => [r.result, r.message])).toEqual([
      [true, 'Fetch is in idle'],
      [false, 'not yet'],
    ])
  })
})
