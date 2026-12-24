---
'@switchyard-ts/interop': patch
---

Fixes in the converters:

- `toXState`, `fromXState` and `toScxml` again convert configs with about 1,750 to 2,300 nested levels.
- `fromXState` keeps a named delay. Before, its key became `NaN`.
- `toScxml` writes the default of a history state at the root, and refuses a state key with a space.
- `toClassSource` writes source that compiles in more cases: states with one PascalCase name, an action or an actor of two states, a name of an event or of a `Machine` member, a named delay (it gets a getter), a config with no id, a transition on a region or between two regions.
- `toClassSource` lists each part that it cannot convert: transitions into a nested parallel state, and the guard and actions of `onDone` and `onError`. It names the actions of `always` and `after` transitions in a comment.
