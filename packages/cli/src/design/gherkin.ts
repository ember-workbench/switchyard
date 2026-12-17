// `design gherkin`: each tour of a design as a Gherkin scenario. The words come from the design:
// the `say` of each event is a When step, and each `expect` is a Then step on the state, with a
// design check when the state has a screen. The steps of the state and of the screen are the
// shared steps of `@harnessed-ts/playwright/design`.
import { isString } from '@sindresorhus/is'
import type { Analysis } from './analyze.js'

const quote = (s: string) => s.replace(/"/g, '\\"')

type Step = NonNullable<Analysis['source']['tours']>[number]['steps'][number]

/** The `Given`, `Then` and `And` lines of the `expect` of one step. */
function expectLines(analysis: Analysis, step: Step, subject: string, first: boolean): string[] {
  const lines: string[] = []
  for (const [region, value] of Object.entries(step.expect ?? {})) {
    const state = region ? `${region}.${value}` : value
    const word = lines.length ? 'And' : first ? 'Given' : 'Then'
    lines.push(`    ${word} the "${quote(subject)}" is in the state "${quote(state)}"`)
    const screen = analysis.screens[state]
    if (isString(screen))
      lines.push(`    And the "${quote(subject)}" matches the design "${quote(screen)}"`)
  }
  return lines
}

/** The lines of one scenario. */
function scenarioLines(
  analysis: Analysis,
  tour: NonNullable<Analysis['source']['tours']>[number],
  words: { say: Record<string, string>; subject: string },
): string[] {
  const { say, subject } = words
  const lines: string[] = []
  if (tour.reqs?.length) lines.push(`  ${tour.reqs.map(r => `@${r}`).join(' ')}`)
  lines.push(`  Scenario: ${tour.name}`)
  let first = true
  for (const step of tour.steps) {
    if (step.send) {
      lines.push(`    When ${say[step.send] ?? step.send}`)
      first = false
    }
    lines.push(...expectLines(analysis, step, subject, first))
  }
  return lines
}

/** The feature file of the tours of a design. `subject` is the name of the harness in the steps. */
export function toGherkin(analysis: Analysis, subject: string): string {
  const design = analysis.source
  const say: Record<string, string> = {}
  for (const group of Object.values(design.events))
    for (const [name, spec] of Object.entries(group)) say[name] = spec.say
  const lines = [`Feature: ${analysis.title}`, `  ${analysis.summary}`, '']
  for (const tour of design.tours ?? [])
    lines.push(...scenarioLines(analysis, tour, { say, subject }), '')
  return lines.join('\n')
}
