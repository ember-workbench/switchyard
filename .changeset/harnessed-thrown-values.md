---
'@switchyard-ts/harnessed': patch
---

`modelTests` shows the value when a check or `matchScreen` throws something that is not an `Error`. Before, the message ended in `undefined`, or a `TypeError` replaced it.
