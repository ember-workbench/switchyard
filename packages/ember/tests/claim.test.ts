import { describe, expect, it, vi } from 'vitest'
import { claimAdapter, checkWaiter, WAITER_NAME } from '../src/claim'

const scope = () => ({}) as Record<symbol, unknown>

describe('claimAdapter', () => {
  it('gives no warning for the first copy that claims a scope', () => {
    const warn = vi.fn()
    expect(claimAdapter(scope(), warn)).toBe(true)
    expect(warn).not.toHaveBeenCalled()
  })

  it('gives exactly one warning when more copies claim the same scope', () => {
    const warn = vi.fn()
    const s = scope()
    claimAdapter(s, warn)
    expect(claimAdapter(s, warn)).toBe(false)
    expect(claimAdapter(s, warn)).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('tells how to fix it: align the versions and use peerDependencies', () => {
    const warn = vi.fn()
    const s = scope()
    claimAdapter(s, warn)
    claimAdapter(s, warn)
    const [text] = warn.mock.calls[0] as [string]
    expect(text).toContain('peerDependencies')
    expect(text).toContain('@switchyard-ts/ember')
    expect(text).toContain('@switchyard-ts/core')
  })
})

// A copy from before this guard does not claim the scope. Its waiter has the same name, so the
// guard finds it in the shared waiter registry instead.
describe('checkWaiter', () => {
  const own = { name: WAITER_NAME }

  it('gives no warning when the registered waiter is our own', () => {
    const warn = vi.fn()
    checkWaiter(own, [own, { name: 'other:waiter' }], scope(), warn)
    expect(warn).not.toHaveBeenCalled()
  })

  it('gives no warning when no waiter has the name yet', () => {
    const warn = vi.fn()
    checkWaiter(own, [{ name: 'other:waiter' }], scope(), warn)
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns one time when a waiter of a copy without the guard has the name', () => {
    const warn = vi.fn()
    const s = scope()
    const old = { name: WAITER_NAME }
    checkWaiter(own, [old], s, warn)
    checkWaiter(own, [old], s, warn)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('shares the one warning with claimAdapter', () => {
    const warn = vi.fn()
    const s = scope()
    claimAdapter(s, warn)
    claimAdapter(s, warn)
    checkWaiter(own, [{ name: WAITER_NAME }], s, warn)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
