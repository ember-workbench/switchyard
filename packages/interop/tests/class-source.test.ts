import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Machine } from '@switchyard-ts/core'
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
