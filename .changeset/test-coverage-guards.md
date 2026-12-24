---
'@switchyard-ts/test': patch
---

`coverage` counts more: the guard of a transition that each state handles, the guard of an eventless transition, and a transition whose event is a pattern (`media.*`, `*`). Before, no run could reach these branches. `simplePaths` stops at its `limit`.
