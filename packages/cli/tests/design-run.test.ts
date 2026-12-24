// `switchyard design`: screens, the Gherkin export and the result of a test run on the page.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { analyzeDesign, run } from '../src/index.js'

// Each test compiles a design, and some type-check it: more than the default 5 seconds on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const fixtures = dirname(fileURLToPath(new URL('./fixtures/fetch.ts', import.meta.url)))

async function cli(...argv: string[]) {
  let out = ''
  const code = await run(argv, { write: s => void (out += s) })
  return { code, out }
}

let tmp: string
let dir: string

beforeEach(async () => {
  // Under the package, so the design's bare imports resolve as they do in a project.
  tmp = mkdtempSync(join(fixtures, '.tmp-design-'))
  dir = join(tmp, 'design')
  const made = await cli(
    'design',
    'new',
    dir,
    '--title',
    'Form save',
    '--class',
    'FormSaveMachine',
    '--owner',
    'Test Owner',
    '--date',
    '2026-01-02',
  )
  expect(made.code, made.out).toBe(0)
})

afterEach(() => rmSync(tmp, { recursive: true, force: true }))

function edit(name: string, old: string | RegExp, text: string) {
  const path = join(dir, name)
  const before = readFileSync(path, 'utf8')
  const after = before.replace(old, text)
  expect(after, `${name} has no ${String(old)}`).not.toBe(before)
  writeFileSync(path, after)
}

/** The problems that `check` finds, without the type check (one test covers it). */
const problems = async () => (await analyzeDesign(dir, { typecheck: false })).problems.join('\n')

describe('design new', () => {
  it('writes the three files of a design that passes check', async () => {
    for (const f of ['machine.ts', 'design.ts', 'ui.html'])
      expect(existsSync(join(dir, f))).toBe(true)
    expect(readFileSync(join(dir, 'machine.ts'), 'utf8')).toContain('class FormSaveMachine')
    expect(readFileSync(join(dir, 'design.ts'), 'utf8')).toContain('2026-01-02')
    const checked = await cli('design', 'check', dir)
    expect(checked.out).toMatch(/no problems, 5 checks pass in 1 tour/)
    expect(checked.code).toBe(0)
  })

  it('refuses a class name that is not PascalCase with a Machine suffix', async () => {
    const r = await cli(
      'design',
      'new',
      join(tmp, 'x'),
      '--title',
      'X',
      '--class',
      'upload',
      '--owner',
      'X',
    )
    expect(r.code).toBe(1)
    expect(r.out).toContain('PascalCase')
  })

  it('refuses a folder that has files', async () => {
    const r = await cli(
      'design',
      'new',
      dir,
      '--title',
      'X',
      '--class',
      'UploadMachine',
      '--owner',
      'X',
    )
    expect(r.code).toBe(1)
    expect(r.out).toContain('not empty')
  })
})

describe('design new, with words that are not safe in source text', () => {
  it.each([
    ['--title', 'X */ ;globalThis.x = 1 /** ok'],
    ['--title', 'A\u2028B'],
    ['--title', 'A\nB'],
    ['--owner', "it's `me`"],
  ])('refuses %s %j', async (flag, value) => {
    const words = { '--title': 'X', '--owner': 'X', [flag]: value }
    const r = await cli(
      'design',
      'new',
      join(tmp, 'y'),
      '--title',
      words['--title']!,
      '--class',
      'UploadMachine',
      '--owner',
      words['--owner']!,
    )
    expect(r.code).toBe(1)
    expect(r.out).toContain('can have letters, digits, spaces and')
    expect(existsSync(join(tmp, 'y'))).toBe(false)
  })
})

const SCREENS = `  screens: {
    'save.idle': 'ui.html#save=idle',
    'save.saving': { ui: false, why: 'It shows for less than a second.' },
    'save.failed': 'ui.html#save=failed',
  },
  watch: {`

describe('screens', () => {
  it('accepts a screen or a reason for each leaf state', async () => {
    edit('design.ts', '  watch: {', SCREENS)
    expect(await problems()).toBe('')
  })

  it('finds a leaf state with no screen', async () => {
    edit(
      'design.ts',
      '  watch: {',
      SCREENS.replace("    'save.failed': 'ui.html#save=failed',\n", ''),
    )
    expect(await problems()).toContain(
      'screens: state "save.failed" has no screen: give a design ref, or { ui: false, why }',
    )
  })

  it('finds a screen for no state, a reason that is empty and a ref that is not safe', async () => {
    edit(
      'design.ts',
      '  watch: {',
      SCREENS.replace("'It shows for less than a second.'", "''")
        .replace("'ui.html#save=idle'", "'javascript:alert(1)'")
        .replace('  watch: {', "    'save.gone': 'ui.html',\n  },\n  watch: {")
        .replace("'ui.html#save=failed',\n  },", "'ui.html#save=failed',"),
    )
    const found = await problems()
    expect(found).toContain('screens["save.gone"] names no state')
    expect(found).toContain('screens["save.saving"]: ui: false needs a reason in why')
    expect(found).toContain(
      'screens["save.idle"]: "javascript:alert(1)" must be a relative path or an https URL',
    )
  })

  it('finds a ref to a file that is not in the design folder', async () => {
    edit('design.ts', '  watch: {', SCREENS.replace("'ui.html#save=failed'", "'ui/failed.html'"))
    expect(await problems()).toContain('screens["save.failed"]: ui/failed.html is not a file')
  })

  it('accepts an https ref, and refuses a path from the root of the host', async () => {
    edit(
      'design.ts',
      '  watch: {',
      SCREENS.replace("'ui.html#save=idle'", "'https://example.test/idle.html'").replace(
        "'ui.html#save=failed'",
        "'/failed.html'",
      ),
    )
    expect(await problems()).toBe(
      'screens["save.failed"]: "/failed.html" must be a relative path or an https URL',
    )
  })

  it('needs no screens: a design without them checks as before', async () => {
    expect(await problems()).toBe('')
  })
})

describe('design gherkin', () => {
  it('writes each tour as a scenario, with the state and the screen after each event', async () => {
    edit('design.ts', '  watch: {', SCREENS)
    edit(
      'design.ts',
      "name: 'A failed save, then a good one',",
      "name: 'A failed save, then a good one',\n      reqs: ['FR-2'],",
    )
    const r = await cli('design', 'gherkin', dir, '--subject', 'save form')
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('Feature: Form save')
    expect(r.out).toContain('  @FR-2\n  Scenario: A failed save, then a good one')
    expect(r.out).toContain('    Then the "save form" is in the state "save.idle"')
    expect(r.out).toContain('    And the "save form" matches the design "ui.html#save=idle"')
    expect(r.out).toContain('    When Save on the form')
    expect(r.out).toContain('    Then the "save form" is in the state "save.saving"')
    expect(r.out).not.toContain('matches the design "undefined"')
    expect(r.out).toContain('    When The save failed')
  })

  it('writes the feature file with --out', async () => {
    const out = join(tmp, 'e2e', 'save.feature')
    const r = await cli('design', 'gherkin', dir, '--out', out)
    expect(r.code, r.out).toBe(0)
    expect(readFileSync(out, 'utf8')).toContain('Then the "form save" is in the state "save.idle"')
  })
})

/** A Playwright JSON report with one test, its design comparisons and its trace. */
function report(
  matches: { ref: string; pass: boolean; ratio: number; message?: string }[],
  trace: unknown,
) {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64')
  const attachments = [
    ...matches.map(m => ({
      name: `design-match: ${m.ref}`,
      contentType: 'application/json',
      body: b64({
        ref: m.ref,
        pass: m.pass,
        ratio: m.ratio,
        message: m.message ?? '',
        regions: [],
      }),
    })),
    { name: 'switchyard-trace', contentType: 'application/json', body: b64([trace]) },
  ]
  const file = join(tmp, 'report.json')
  writeFileSync(
    file,
    JSON.stringify({
      suites: [
        {
          title: 'save',
          specs: [{ title: 'save', tests: [{ results: [{ status: 'passed', attachments }] }] }],
          suites: [],
        },
      ],
    }),
  )
  return file
}

const TRACE = {
  machine: 'FormSaveMachine',
  name: 'save form',
  states: [['save.idle'], ['save.saving'], ['save.failed']],
  events: [
    {
      event: 'submit',
      from: ['save.idle'],
      taken: [{ source: 'save.idle', target: 'save.saving' }],
    },
    {
      event: 'failed',
      from: ['save.saving'],
      taken: [{ source: 'save.saving', target: 'save.failed' }],
    },
  ],
}

describe('design build --run', () => {
  it('shows the result of each screen and the coverage of the run on the page', async () => {
    edit('design.ts', '  watch: {', SCREENS)
    const file = report(
      [
        { ref: 'ui.html#save=idle', pass: true, ratio: 0.002 },
        {
          ref: 'docs/designs/save/ui.html#save=failed',
          pass: false,
          ratio: 0.031,
          message: 'region "retry" moved 14 px right',
        },
      ],
      TRACE,
    )
    const r = await cli('design', 'build', dir, '--run', file)
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('screens: 1 match, 1 fails, 0 not reached')
    const html = readFileSync(join(dir, 'machine.html'), 'utf8')
    expect(html).toContain('id="screens"')
    expect(html).toMatch(/<tr data-result="pass">\s*<td><code>save\.idle<\/code><\/td>/)
    expect(html).toContain('Matches, 0.2% of the pixels differ')
    expect(html).toMatch(/data-result="fail"[\s\S]*region &#34;retry&#34; moved 14 px right/)
    expect(html).toContain('<iframe src="ui.html#save=idle"')
    expect(html).toContain('No screen: It shows for less than a second.')
    expect(html).toMatch(
      /States <b>4 of 4<\/b> · Transitions <b>2 of 4<\/b> · Guard branches <b>1 of 4<\/b>/,
    )
    expect(html).toContain('transition not taken: save.failed -&#62; save.saving: submit [canEdit]')
  })

  it('shows Not run with no --run, and Not reached for a state that no test reached', async () => {
    edit('design.ts', '  watch: {', SCREENS)
    await cli('design', 'build', dir)
    expect(readFileSync(join(dir, 'machine.html'), 'utf8')).toContain('Not run')
    const file = report([], { ...TRACE, states: [['save.idle']], events: [] })
    await cli('design', 'build', dir, '--run', file)
    expect(readFileSync(join(dir, 'machine.html'), 'utf8')).toMatch(
      /data-result="missing"[\s\S]*Not reached/,
    )
  })

  it('copies each screen file next to a page that --out writes in another folder', async () => {
    edit('design.ts', '  watch: {', SCREENS)
    const out = join(tmp, 'site', 'designs', 'save.html')
    const r = await cli('design', 'build', dir, '--out', out)
    expect(r.code, r.out).toBe(0)
    expect(existsSync(join(tmp, 'site', 'designs', 'ui.html'))).toBe(true)
    expect(r.out).toContain('1 screen file copied')
  })

  it('refuses a report that it cannot read', async () => {
    writeFileSync(join(tmp, 'bad.json'), '{')
    const r = await cli('design', 'build', dir, '--run', join(tmp, 'bad.json'))
    expect(r.code).toBe(1)
    expect(r.out).toContain('is not a Playwright JSON report')
  })
})
