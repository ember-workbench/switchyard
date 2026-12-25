// `design build --run <report>`: reads a Playwright JSON report and gives the result of each
// screen and the coverage of the machine. A test adds two kinds of attachment:
//
// - `design-match: <ref>`, from `@harnessed-ts/playwright/design`: the result of one comparison.
// - `switchyard-trace`, the traces that `exposeMachine` of `@switchyard-ts/test` kept in the page.
import { isObject, isString } from '@sindresorhus/is'
import { coverage, type CoverageReport, type MachineTrace } from '@switchyard-ts/test'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { Analysis } from './analyze.js'
import { DesignError } from './analyze.js'

/** The result of one state on the page. */
export interface ScreenResult {
  /** The leaf state id. */
  state: string
  /** The design ref, or none for a state with `ui: false`. */
  ref?: string
  /** Why the state has no screen. */
  why?: string
  /** `pass` and `fail` for a compared screen. `reached` when no test compared it. */
  result: 'pass' | 'fail' | 'reached' | 'missing' | 'not-run'
  /** The largest part of the pixels that differed, from 0 to 1. */
  ratio?: number
  /** The first problem of a failed comparison. */
  note?: string
}

/** What one test run shows about a design. */
export interface RunSummary {
  /** One result for each leaf state. */
  screens: ScreenResult[]
  /** The coverage of the traces in the run, when it has traces. */
  coverage?: CoverageReport
}

interface Attachment {
  name: string
  contentType?: string
  body?: string
  path?: string
}

/** One `design-match` attachment: a screen compared with its design. */
export interface Match {
  /** The design ref. */
  ref: string
  /** True when the screen matched. */
  pass: boolean
  /** The largest part of the pixels that differed, from 0 to 1. */
  ratio: number
  /** The failure message. */
  message?: string
}

/** Each attachment of each test result in a Playwright JSON report. */
function attachments(report: unknown): Attachment[] {
  const out: Attachment[] = []
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!isObject(node)) return
    const record = node as Record<string, unknown>
    if (Array.isArray(record['attachments'])) out.push(...(record['attachments'] as Attachment[]))
    for (const key of ['suites', 'specs', 'tests', 'results']) visit(record[key])
  }
  visit(report)
  return out
}

function readBody(a: Attachment, base: string): string | undefined {
  if (a.body !== undefined) return Buffer.from(a.body, 'base64').toString('utf8')
  if (a.path) {
    const file = resolve(base, a.path)
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined
  }
  return undefined
}

/** The ref of an attachment names a screen when it is the screen, or ends with `/<screen>`. */
const names = (ref: string, screen: string) => ref === screen || ref.endsWith(`/${screen}`)

const reached = (trace: MachineTrace[], state: string) =>
  trace.some(t =>
    t.states.some(leaves => leaves.some(l => l === state || l.startsWith(`${state}.`))),
  )

/** The report at `file`, parsed. Throws when it is not a Playwright JSON report. */
function parseReport(file: string): unknown {
  let report: unknown
  try {
    report = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new DesignError(`${file} is not a Playwright JSON report: use the json reporter.`)
  }
  if (!isObject(report) || !('suites' in report))
    throw new DesignError(`${file} is not a Playwright JSON report: use the json reporter.`)
  return report
}

/** Reads the body of one attachment as JSON, into `matches` or `traces`. */
function collect(
  a: Attachment,
  body: string,
  found: { matches: Match[]; traces: MachineTrace[] },
): void {
  const { matches, traces } = found
  if (a.name.startsWith('design-match: ')) matches.push(JSON.parse(body) as Match)
  else if (a.name === 'switchyard-trace') traces.push(...[JSON.parse(body) as MachineTrace].flat())
}

/** Reads the report at `file` for the design of `analysis`. */
export function readRun(file: string, analysis: Analysis): RunSummary {
  const report = parseReport(file)
  const base = dirname(resolve(file))
  const matches: Match[] = []
  const traces: MachineTrace[] = []
  for (const a of attachments(report)) {
    const body = readBody(a, base)
    if (body === undefined) continue
    try {
      collect(a, body, { matches, traces })
    } catch {
      throw new DesignError(`${file}: the attachment "${a.name}" is not JSON.`)
    }
  }
  const cov = coverage(analysis.machineClass)
  for (const t of traces) cov.add(t)
  return { screens: screenResults(analysis, matches, traces), coverage: cov.report() }
}

/** The result of the comparisons of one screen: the first failure, else a pass. */
function compared(base: ScreenResult, mine: Match[]): ScreenResult {
  const failed = mine.find(m => !m.pass)
  const ratio = Math.max(...mine.map(m => m.ratio))
  const note =
    failed?.message
      ?.split('\n')
      .map(l => l.trim())
      .find(l => l.startsWith('region')) ?? failed?.message
  return { ...base, result: failed ? 'fail' : 'pass', ratio, ...(note ? { note } : {}) }
}

/** The result of each leaf state. With no run, each one is `not-run`. */
export function screenResults(
  analysis: Analysis,
  matches?: Match[],
  traces: MachineTrace[] = [],
): ScreenResult[] {
  return analysis.leaves.map(state => {
    const screen = analysis.screens[state]
    const base: ScreenResult = isString(screen)
      ? { state, ref: screen, result: 'not-run' }
      : { state, ...(screen ? { why: screen.why } : {}), result: 'not-run' }
    if (!matches) return base
    const mine = base.ref ? matches.filter(m => names(m.ref, base.ref!)) : []
    if (mine.length) return compared(base, mine)
    return { ...base, result: reached(traces, state) ? 'reached' : 'missing' }
  })
}
