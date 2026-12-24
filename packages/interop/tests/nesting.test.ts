import type { MachineConfig } from '@switchyard-ts/core'
import { expect, it } from 'vitest'
import { fromXState, toScxml, toXState, type XStateNode } from '../src/index.js'

// The converters call themselves for each level. These depths worked before the split of the
// converters into helpers: a helper between two levels costs stack.

/** A config with `depth` states, each in the one before it. */
function nested(depth: number, extra: object = {}): MachineConfig & XStateNode {
  let node = {}
  for (let i = 0; i < depth; i++) node = { ...extra, states: { a: node } }
  return node
}

/** The number of levels in a result, read with a loop. */
function depthOf(root: { states?: object }): number {
  let depth = 0
  let node: { states?: object } | undefined = root
  while ((node = (node?.states as { a?: object } | undefined)?.a)) depth++
  return depth
}

it('toXState writes 2343 levels', () => {
  expect(depthOf(toXState(nested(2343)))).toBe(2343)
})

it('fromXState reads 1952 levels', () => {
  expect(depthOf(fromXState(nested(1952, { initial: 'a' })))).toBe(1952)
})

it('toScxml writes 1757 levels', () => {
  expect(toScxml(nested(1757)).match(/<state /g)).toHaveLength(1757)
})
