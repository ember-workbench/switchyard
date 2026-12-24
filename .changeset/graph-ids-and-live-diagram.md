---
'@switchyard-ts/graph': patch
---

Fixes in the diagrams:

- `toMermaid`, `toDot` and `topologyToMermaid` give each state and actor its own id. Before, two paths that differ only in a sign (`a.b` and `a_b`) became one node.
- `toDot` puts a DOT keyword (`node`, `edge`) and an id that starts with a digit in quotation marks.
- The interface view leaves out an entry or exit action with no name.
- The live diagram flashes the transition of the event when two transitions go between the same states, and a second flash has its full time.
- `<switchyard-diagram>` follows its machine again after a move in the page.
