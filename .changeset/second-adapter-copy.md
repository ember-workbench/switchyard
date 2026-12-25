---
'@switchyard-ts/ember': patch
---

The adapter warns one time when an app loads a second copy of `@switchyard-ts/ember`. The warning tells you to align the versions and to list `@switchyard-ts/ember` and `@switchyard-ts/core` in `peerDependencies`. It also finds a copy from 0.8.1 or earlier, after that copy starts its first `@after` timer.
