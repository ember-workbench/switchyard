---
'@switchyard-ts/test': patch
---

`coverage` counts more: the guard of a transition that each state handles, the guard of an eventless transition, and a transition whose event is a pattern (`media.*`, `*`). Before, no run could reach these branches. Such a guard counts only for an event that ran it: not when an earlier transition took the event. `simplePaths` stops at its `limit`.
