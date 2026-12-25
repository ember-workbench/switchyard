// An app must load one copy of this adapter. Two copies each build a waiter with the same name,
// so @ember/test-waiters warns, and the shared registry keeps only one of the two waiters.

/** The name of the waiter that holds `settled()` for `@after` timers. */
export const WAITER_NAME = '@switchyard-ts/ember:after'

const CLAIM = Symbol.for('@switchyard-ts/ember')
const WARNED = Symbol.for('@switchyard-ts/ember:warned')

type Scope = Record<symbol, unknown>
type Warn = (message: string) => void

const MESSAGE =
  '@switchyard-ts/ember: this app loads more than one copy of the adapter. ' +
  'Align the versions so that one copy loads. ' +
  'An addon that uses Switchyard must list @switchyard-ts/ember and @switchyard-ts/core ' +
  'in peerDependencies, not in dependencies.'

function warnOnce(scope: Scope, warn: Warn): void {
  if (scope[WARNED]) return
  scope[WARNED] = true
  warn(MESSAGE)
}

/**
 * Marks `scope` as used by this copy. Returns false, and warns one time for all copies, if a
 * copy claimed it before.
 */
export function claimAdapter(
  scope: Scope = globalThis as Scope,
  warn: Warn = console.warn,
): boolean {
  if (scope[CLAIM]) {
    warnOnce(scope, warn)
    return false
  }
  scope[CLAIM] = true
  return true
}

/**
 * Finds a copy from before this guard (0.8.1 and earlier): its waiter has our name in the shared
 * registry. Call it before and after `own` registers, because the last waiter to
 * register replaces the earlier one.
 */
export function checkWaiter(
  own: object,
  registered: readonly { name: string }[],
  scope: Scope = globalThis as Scope,
  warn: Warn = console.warn,
): void {
  if (registered.some(w => w.name === WAITER_NAME && w !== own)) warnOnce(scope, warn)
}
