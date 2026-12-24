---
'@switchyard-ts/core': patch
---

Fixes in the interpreter and the machine class:

- `always` in a config can be any iterable again.
- `restore` with a snapshot that it rejects changes nothing. Before, the recorded history of the bad snapshot stayed.
- An actor stops when a new one takes its id. Before, its signal did not abort and its cleanup did not run.
- A spawned machine stops with its parent also when a later machine took its id.
- `waitFor` rejects when its predicate throws. Before, the error went to the code that sent the event.
- A transition with an unknown `in` gives an error with the name of the region.
