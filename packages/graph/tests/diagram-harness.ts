// The harness of a drawn statechart. Each state is a `<g data-state>` and each transition a
// `<g data-event>`. Under `testIdAttribute: 'data-*'`, `testId('state')` finds `[data-state]`.
import { ByRole, ByTestId, ComponentHarness, Harness, testId, type Query } from '@harnessed-ts/core'

/** The paths of the elements whose class has `flag`, read from `attribute`. */
const flagged = (all: Query, flag: string, attribute: string) =>
  all
    .map(async el =>
      ((await el.attribute('class')) ?? '').split(' ').includes(flag)
        ? el.attribute(attribute)
        : null,
    )
    .then(values => values.filter(v => v !== null))

@Harness({ host: testId('diagram') })
export class DiagramHarness extends ComponentHarness {
  @ByRole('img', { name: /statechart$/ }) private accessor svg!: Query
  @ByTestId('state') private accessor states!: Query
  @ByTestId('event') private accessor edges!: Query

  /** Resolves when the diagram is drawn. */
  drawn = () => this.svg.waitFor('visible')
  /** The paths of the active states, in document order. */
  active = () => flagged(this.states, 'sy-active', 'data-state')
  /** The event of the transition that flashes now, or none. */
  taken = () => this.allTaken().then(events => events[0])
  /** The event of each transition that flashes now. */
  allTaken = () => flagged(this.edges, 'sy-taken', 'data-event')
}
