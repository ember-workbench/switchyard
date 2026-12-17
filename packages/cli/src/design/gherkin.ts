// `design gherkin`: each tour of a design as a Gherkin scenario. The words come from the design:
// the `say` of each event is a When step, and each `expect` is a Then step on the state, with a
// design check when the state has a screen. The steps of the state and of the screen are the
// shared steps of `@harnessed-ts/playwright/design`.
import { isString } from '@sindresorhus/is'
import type { Analysis } from './analyze.js'

const quote = (s: string) => s.replace(/"/g, '\\"')

/** The feature file of the tours of a design. `subject` is the name of the harness in the steps. */
export function toGherkin(analysis: Analysis, subject: string): string {
  const design = analysis.source
  const say: Record<string, string> = {}
  for (const group of Object.values(design.events))
    for (const [name, spec] of Object.entries(group)) say[name] = spec.say
  const lines = [`Feature: ${analysis.title}`, `  ${analysis.summary}`, '']
  const screens = analysis.screens
  for (const tour of design.tours ?? []) {
    if (tour.reqs?.length) lines.push(`  ${tour.reqs.map(r => `@${r}`).join(' ')}`)
    lines.push(`  Scenario: ${tour.name}`)
    let first = true
    for (const step of tour.steps) {
      if (step.send) {
        lines.push(`    When ${say[step.send] ?? step.send}`)
        first = false
      }
      let then = true
      for (const [region, value] of Object.entries(step.expect ?? {})) {
        const state = region ? `${region}.${value}` : value
        const word = then ? (first ? 'Given' : 'Then') : 'And'
        lines.push(`    ${word} the "${quote(subject)}" is in the state "${quote(state)}"`)
        then = false
        const screen = screens[state]
        if (isString(screen))
          lines.push(`    And the "${quote(subject)}" matches the design "${quote(screen)}"`)
      }
    }
    lines.push('')
  }
  return lines.join('\n')
}
