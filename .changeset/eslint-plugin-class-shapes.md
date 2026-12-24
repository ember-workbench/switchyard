---
'@switchyard-ts/eslint-plugin': patch
---

The rules read `export default class extends State`: before, a static field in it stopped ESLint with a `TypeError`. `no-unknown-guard` checks a `guard` only in a decorator, not each `guard` key in the body of a method. The fix of `state-brand` writes correct code when the members are on the line of the brace.
