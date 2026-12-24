import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { manualClock, type Machine } from '@switchyard-ts/core'
import { createActor, createMachine, type AnyActorRef } from 'xstate'
import { describe, expect, it } from 'vitest'
import { toClassSource, type XStateNode } from '../src/index.js'

type MachineClass = new () => Machine<unknown> & Record<string, unknown>
const dir = join(dirname(fileURLToPath(import.meta.url)), '.generated')

/** Writes the source of `json` to a file and loads the class from it. */
async function load(json: XStateNode, file: string, name?: string): Promise<MachineClass> {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${file}.ts`)
  writeFileSync(path, toClassSource(json, name))
  const module = (await import(/* @vite-ignore */ path)) as Record<string, MachineClass>
  return Object.values(module).find(c => 'toConfig' in c)!
}

const leaves = (value: unknown, prefix = ''): string[] =>
  typeof value === 'string'
    ? [prefix + value]
    : Object.entries(value as object).flatMap(([k, v]) => leaves(v, `${prefix}${k}.`))

/** The states after each event, from xstate and from the class. */
async function both(json: XStateNode, file: string, events: string[]) {
  const actor: AnyActorRef = createActor(createMachine(json as never)).start()
  const machine = new (await load(json, file))()
  const xstate = [leaves(actor.getSnapshot().value).sort()]
  const ours = [machine.snapshot().configuration.toSorted()]
  for (const type of events) {
    actor.send({ type })
    machine.send(type)
    xstate.push(leaves(actor.getSnapshot().value).sort())
    ours.push(machine.snapshot().configuration.toSorted())
  }
  return { xstate, ours }
}

/** Replaces methods of the class, to see each call. */
function spy(Class: MachineClass, names: string[]) {
  const calls: string[] = []
  for (const n of names)
    Object.defineProperty(Class.prototype, n, { value: () => void calls.push(n) })
  return calls
}

describe('the names in the source', () => {
  it('gives two states with one PascalCase name two members', async () => {
    const json: XStateNode = {
      id: 'twins',
      initial: 'in-progress',
      states: {
        'in-progress': { on: { go: 'in_progress' } },
        in_progress: { on: { go: '状态' } },
        状态: { on: { go: '开始' } },
        开始: {},
      },
    }
    expect(toClassSource(json)).toContain("static InProgress2 = TwinsState.of('in_progress')")
    const { xstate, ours } = await both(json, 'twins', ['go', 'go', 'go'])
    expect(ours).toEqual(xstate)
  })

  it('gives two enums with one name two classes', async () => {
    const child = { initial: 'x', states: { x: { on: { go: '#boxes.state' } } } }
    const json: XStateNode = {
      id: 'boxes',
      initial: 'a',
      states: { a: { initial: 'b', states: { b: child } }, 'a-b': child, state: child },
    }
    const source = toClassSource(json)
    const classes = [...source.matchAll(/^export class (\w+)/gm)].map(m => m[1])
    expect(new Set(classes).size).toBe(classes.length)
    const { xstate, ours } = await both(json, 'boxes', ['go'])
    expect(ours).toEqual(xstate)
  })

  it('does not hide an import with the name of the class', async () => {
    const json: XStateNode = { initial: 'a', states: { a: { on: { go: 'b' } }, b: {} } }
    expect(toClassSource(json)).toContain('export class ImportedMachine extends Machine<')
    const { xstate, ours } = await both(json, 'unnamed', ['go'])
    expect(ours).toEqual(xstate)
  })

  it('writes a class name that is not an identifier in PascalCase', () => {
    expect(toClassSource({ states: { a: {} } }, 'my door')).toContain(
      'export class MyDoor extends Machine<MyDoorState>',
    )
  })
})

describe('the methods of the source', () => {
  it('writes one method for an action of two states', async () => {
    const json: XStateNode = {
      id: 'track',
      initial: 'a',
      states: {
        a: { entry: 'log', exit: 'log', on: { go: 'b' }, after: { 10: ['b', 'a'] } },
        b: { entry: ['log', 'log'] },
      },
    }
    expect(toClassSource(json)).toContain(
      '  @onEntry(TrackState.A)\n  @onExit(TrackState.A)\n  @onEntry(TrackState.B)\n  @onEntry(TrackState.B)\n  log() {}',
    )
    expect(toClassSource(json).match(/after_10A\(\)/g)).toHaveLength(1)
    const Track = await load(json, 'track')
    const calls = spy(Track, ['log'])
    new Track().start().send('go')
    expect(calls).toHaveLength(4)
  })

  it('writes one method for an actor of two states', () => {
    const json: XStateNode = {
      id: 'loads',
      states: {
        a: { invoke: { src: 'load', onDone: 'b' } },
        b: { invoke: { src: 'load', id: 'again' } },
      },
    }
    expect(toClassSource(json)).toContain(
      "  @invoke(LoadsState.A, { onDone: LoadsState.B })\n  @invoke(LoadsState.B, { id: 'again' })\n  async load(",
    )
  })

  it('renames an action or an actor with the name of an event or of a member of Machine', async () => {
    const json: XStateNode = {
      id: 'names',
      initial: 'a',
      states: {
        a: { entry: ['stop', 'save'], on: { save: 'b', stopAction: 'a' } },
        b: { invoke: { src: 'save', id: 'save' } },
      },
    }
    const source = toClassSource(json)
    expect(source).toContain('  stopAction2() {}')
    expect(source).toContain('  saveAction() {}')
    expect(source).toContain("  @invoke(NamesState.B, { id: 'save' })\n  async saveActor(")
    const Names = await load(json, 'names')
    const calls = spy(Names, ['stopAction2', 'saveAction'])
    const m = new Names().start()
    expect(calls).toEqual(['stopAction2', 'saveAction'])
    m.send('save')
    expect(m.snapshot().configuration).toEqual(['b'])
  })

  it('writes a getter for a named delay', async () => {
    const json: XStateNode = {
      id: 'light',
      initial: 'red',
      states: { red: { after: { redFor: 'green', 'two words': 'red' } }, green: {} },
    }
    const source = toClassSource(json)
    expect(source).toContain(
      '  get redFor(): number {\n    return 0 // TODO: the "redFor" delay\n  }',
    )
    expect(source).toContain('  // TODO: delay "two words" is not a getter name')
    delete json.states!['red']!.after!['two words']
    const Light = (await load(json, 'light')) as MachineClass & { clock: unknown }
    const clock = (Light.clock = manualClock())
    const m = new Light().start()
    clock.advance(0)
    expect(m.snapshot().configuration).toEqual(['green'])
  })
})

describe('what the class cannot express', () => {
  it('names the actions of eventless and delayed transitions in the body', () => {
    const source = toClassSource({
      id: 'acts',
      states: {
        a: { always: { target: 'b', actions: ['save', { type: 'log' }] } },
        b: { after: { 5: { target: 'a', actions: 'ring' } } },
      },
    })
    expect(source).toContain('alwaysA() {\n    // xstate actions: save, log\n  }')
    expect(source).toContain('after_5B() {\n    // xstate actions: ring\n  }')
  })
})
