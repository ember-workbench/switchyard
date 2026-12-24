// The errors that building a machine config raises, and the shape of the history fallback.
import { describe, expect, it } from 'vitest'
import { createInterpreter, type MachineConfig } from '../../src/index.js'

const build = (config: MachineConfig) => () => createInterpreter(config)

describe('building a machine', () => {
  it('rejects a state key with a dot', () => {
    expect(build({ states: { 'a.b': {} } })).toThrow('State key "a.b" cannot contain "."')
  })

  it('rejects an initial state that does not exist', () => {
    expect(build({ initial: 'nope', states: { a: {} } })).toThrow(
      'State "(root)" has no initial state "nope"',
    )
  })

  it('rejects an initial history state with no target', () => {
    expect(build({ initial: 'h', states: { h: { type: 'history' }, a: {} } })).toThrow(
      'State "(root)": an initial history state needs a target',
    )
  })

  it('rejects a machine with no states', () => {
    expect(build({})).toThrow('State "(root)" has no initial state "undefined"')
  })

  it('rejects a transition to a state that does not exist', () => {
    expect(build({ states: { a: { on: { go: { target: 'nope' } } } } })).toThrow(
      'State "a" targets unknown state "nope"',
    )
  })

  it('reads `always` and the actions as any iterable', () => {
    const log: string[] = []
    const enter = () => void log.push('enter b')
    const always = new Set([{ target: 'c', guard: () => false }, { target: 'b' }])
    const m = createInterpreter({
      states: { a: { always }, b: { entry: new Set([enter]) }, c: {} },
    } as unknown as MachineConfig).start()
    expect(m.configuration).toEqual(['b'])
    expect(log).toEqual(['enter b'])
  })

  it('rejects a snapshot that names a history state that does not exist', () => {
    const m = createInterpreter({ states: { a: {}, b: {} } })
    expect(() => m.restore({ configuration: ['a'], history: { a: ['b'] } })).toThrow(
      'Snapshot names unknown history state "a"',
    )
  })

  it('a history state with no record enters its target, or the initial state of its parent', () => {
    const config: MachineConfig = {
      states: {
        out: { on: { in: { target: 'box.h' } } },
        box: { states: { h: { type: 'history' }, first: {}, second: {} } },
      },
    }
    const m = createInterpreter(config).start().send({ type: 'in' })
    expect(m.configuration).toEqual(['box', 'box.first'])
    const target = createInterpreter({
      states: {
        out: { on: { in: { target: 'box.h' } } },
        box: { states: { h: { type: 'history', target: 'box.second' }, first: {}, second: {} } },
      },
    } as MachineConfig)
    expect(target.start().send({ type: 'in' }).configuration).toEqual(['box', 'box.second'])
  })

  it('a history state of a parallel state re-enters all its regions', () => {
    const m = createInterpreter({
      states: {
        out: { on: { in: { target: 'par.h' } } },
        par: {
          type: 'parallel',
          states: { h: { type: 'history' }, r1: { states: { a: {} } }, r2: { states: { b: {} } } },
        },
      },
    })
    expect(m.start().send({ type: 'in' }).configuration).toEqual([
      'par',
      'par.r1',
      'par.r1.a',
      'par.r2',
      'par.r2.b',
    ])
  })
})
