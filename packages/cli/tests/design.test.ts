// `switchyard design`: each check rule gets a design that breaks it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { analyzeDesign, buildDesign, run } from '../src/index.js'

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

describe('design check', () => {
  it('prints each problem and exits 1', async () => {
    edit('ui.html', 'data-send="submit"', 'data-send="sumbit"')
    const r = await cli('design', 'check', dir)
    expect(r.code).toBe(1)
    expect(r.out).toContain('- ui.html: data-send="sumbit" names no event')
  })

  it('stops on a type error', async () => {
    edit('design.ts', 'input.canEdit as boolean', 'input.canEdit as number')
    const r = await cli('design', 'check', dir)
    expect(r.code).toBe(1)
    expect(r.out).toContain('design.ts')
  })

  it('finds a state with no note', async () => {
    edit('machine.ts', '  /** The save failed. The error shows until the next try. */\n', '')
    expect(await problems()).toContain('state "save.failed" has no note')
  })

  it('accepts a note in design.ts for a state with no JSDoc', async () => {
    edit('machine.ts', '  /** The save failed. The error shows until the next try. */\n', '')
    edit(
      'design.ts',
      '  watch: {',
      '  notes: { save_failed: { summary: "The save failed.", body: "The error shows." } },\n  watch: {',
    )
    expect(await problems()).toBe('')
  })

  it('finds a note for no state', async () => {
    edit(
      'design.ts',
      '  watch: {',
      '  notes: { save_gone: { summary: "x", body: "x" } },\n  watch: {',
    )
    expect(await problems()).toContain('notes.save_gone names no state')
  })

  it('finds a transition with no reason', async () => {
    edit('machine.ts', '  /** The API saved the form. */\n', '')
    expect(await problems()).toContain('save.saving --saved--> save.idle has no reason')
  })

  it('accepts a reason in design.ts', async () => {
    edit('machine.ts', '  /** The API saved the form. */\n', '')
    edit(
      'design.ts',
      '  watch: {',
      '  reasons: { "saved@save.saving": "The API saved the form." },\n  watch: {',
    )
    expect(await problems()).toBe('')
  })

  it('finds a reason for no transition', async () => {
    edit('design.ts', '  watch: {', '  reasons: { "saved@save.idle": "Nothing." },\n  watch: {')
    expect(await problems()).toContain('reasons["saved@save.idle"] names no transition')
  })

  it('finds an event in no group', async () => {
    edit('design.ts', /\n\s*failed: \{ say: 'The save failed' \},/, '')
    expect(await problems()).toContain('event failed is in no events group')
  })

  it('finds an emit with no action line', async () => {
    edit('design.ts', /\n\s*saveForm: 'The app asks[^\n]*/, '')
    expect(await problems()).toContain('action saveForm has no line in actions')
  })

  it('finds an action line for no action', async () => {
    edit('design.ts', '  actions: {', "  actions: {\n    deleteForm: 'Nothing sends this.',")
    expect(await problems()).toContain('actions.deleteForm is not an emit or an action')
  })

  it('finds a UI control that sends an unknown event', async () => {
    edit('ui.html', 'data-send="submit"', 'data-send="sumbit"')
    expect(await problems()).toContain('data-send="sumbit" names no event')
  })

  it('finds a UI part that shows in an unknown state', async () => {
    edit('ui.html', 'data-when="save.failed"', 'data-when="save.broken"')
    expect(await problems()).toContain('"save.broken" is not a state path')
  })

  it('finds a UI control for an unknown input', async () => {
    edit('ui.html', '<label>Name', '<input type="checkbox" data-input="canDelete"><label>Name')
    expect(await problems()).toContain('data-input="canDelete" names no input')
  })

  it('finds an input with a name that is not an identifier', async () => {
    edit(
      'design.ts',
      '    canEdit: {',
      "    'can\"edit': { label: 'x', value: true },\n    canEdit: {",
    )
    expect(await problems()).toContain('inputs: "can\\"edit" must be an identifier')
  })

  it('uses the JSDoc of an @always method as the reason, and asks for no action line', async () => {
    edit('machine.ts', 'import { Machine,', 'import { always, Machine,')
    edit(
      'machine.ts',
      '  // Emitted events.',
      '  /** A user who cannot edit sees no error. */\n  @always({ from: Save.Failed, to: Save.Idle, guard: (m: ExampleMachine) => !m.canEdit })\n  reset() {}\n\n  // Emitted events.',
    )
    const result = await analyzeDesign(dir, { typecheck: false })
    expect(result.problems).toEqual([])
    expect(result.reasons['always@save.failed']).toBe('A user who cannot edit sees no error.')
    expect(result.scxml).toContain('<!-- A user who cannot edit sees no error. -->')
  })

  it('finds a link that is not http, https or a relative path', async () => {
    edit(
      'design.ts',
      'links: [],',
      "links: [\n    { label: 'Spec', href: 'docs/spec.md' },\n    { label: 'Bad', href: 'javascript:alert(1)' },\n  ],",
    )
    const found = await problems()
    expect(found).toContain(
      'links: "javascript:alert(1)" must be an http(s) URL or a relative path',
    )
    expect(found.split('\n')).toHaveLength(1)
  })

  it('reads a binding in single quotes', async () => {
    edit('ui.html', 'data-when="save.failed"', "data-when='save.broken'")
    expect(await problems()).toContain('"save.broken" is not a state path')
  })

  it('finds data-args that is not a JSON array', async () => {
    edit('ui.html', 'data-send="submit"', 'data-send="submit" data-args=\'[1,\'')
    expect(await problems()).toContain("ui.html: data-args='[1,' must be a JSON array")
  })

  it('finds a tour step that needs the page for its arguments', async () => {
    edit(
      'design.ts',
      "submit: { say: 'Save on the form' }",
      "submit: { say: 'Save on the form', args: ctx => [ctx.root.id] }",
    )
    expect(await problems()).toContain(
      'step 2 sends submit, whose args read the page: give the step its own args',
    )
  })

  it('finds a tour step that fails', async () => {
    edit(
      'design.ts',
      "send: 'failed',\n          expect: { save: 'failed' }",
      "send: 'failed',\n          expect: { save: 'idle' }",
    )
    expect(await problems()).toContain('expected save.idle, but save is in save.failed')
  })

  it('finds a tour step that does not emit', async () => {
    edit('design.ts', "emits: ['saveForm']", "emits: ['deleteForm']")
    expect(await problems()).toContain('expected emit deleteForm')
  })

  it('finds a design where no tour checks anything', async () => {
    const path = join(dir, 'design.ts')
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(/\n\s*(expect: \{[^}]*\}|emits: \[[^\]]*\]),/g, ''),
    )
    expect(await problems()).toContain('no tour has an expect step')
  })

  it('finds an empty changelog, an empty owner and a bad status', async () => {
    edit('design.ts', /changelog: \[[^\]]*\],/, 'changelog: [],')
    edit('design.ts', "owner: 'Test Owner'", "owner: ' '")
    edit('design.ts', "status: 'Draft'", "status: 'Done' as 'Draft'")
    const found = await problems()
    expect(found).toContain('changelog is empty')
    expect(found).toContain('owner is empty')
    expect(found).toContain('status "Done" must be Draft, In review or Approved')
  })

  it('finds a delayed transition, which has no SCXML form here', async () => {
    edit('machine.ts', 'import { Machine,', 'import { after, Machine,')
    edit(
      'machine.ts',
      '  // Emitted events.',
      '  /** The save takes too long. */\n  @after(5000, { from: Save.Saving, to: Save.Failed })\n  timeout() {}\n\n  // Emitted events.',
    )
    expect(await problems()).toContain('delayed transitions and invokes have no SCXML form here')
  })
})

describe('the analysis', () => {
  it('gives the SCXML with the chart paths as ids and the reasons as comments', async () => {
    const { scxml } = await analyzeDesign(dir, { typecheck: false })
    expect(scxml).toContain('<state id="save.saving">')
    expect(scxml).toContain('target="save.failed"')
    expect(scxml).toContain(
      '<!-- The save failed: the error shows, and the user can try again. -->',
    )
  })

  it('gives the machine as each target', async () => {
    const { targets } = await analyzeDesign(dir, { typecheck: false })
    const byId = Object.fromEntries(targets.map(t => [t.id, t.source]))
    expect(Object.keys(byId)).toEqual(['class', 'xstate', 'mermaid', 'drizzle', 'prisma', 'server'])
    expect(byId['class']).toContain('export class FormSaveMachine')
    expect(JSON.parse(byId['xstate']!)).toHaveProperty('states')
    expect(byId['mermaid']).toContain('stateDiagram-v2')
    expect(byId['drizzle']).toContain("pgTable('form_saves'")
    expect(byId['prisma']).toContain('model FormSave {')
    expect(byId['server']).toContain('export type FormSaveRow')
  })
})

describe('design build', () => {
  it('writes one page with no placeholder left and all of it inline', async () => {
    const artifact = join(tmp, 'artifact.html')
    const r = await cli('design', 'build', dir, '--artifact', artifact)
    expect(r.code, r.out).toBe(0)
    const body = readFileSync(join(dir, 'machine.html'), 'utf8')
    expect(body.startsWith('<!doctype html>')).toBe(true)
    expect(body).not.toMatch(/\{\{[A-Z_]+\}\}/)
    expect(body).toContain('<title>Form save</title>')
    expect(body).toContain('data-send="submit"')
    expect(body).toContain('class="sy-diagram"')
    expect(body).not.toMatch(/<script[^>]+src=/)
    expect(body).not.toMatch(/<link[^>]+stylesheet/)
    const data = JSON.parse(/id="sd-data">(.*?)<\/script>/s.exec(body)![1]!) as {
      targets: { id: string }[]
    }
    expect(data.targets.map(t => t.id)).toContain('prisma')
    // The claude.ai host adds its own doctype.
    expect(readFileSync(artifact, 'utf8').toLowerCase().startsWith('<!doctype')).toBe(false)
  })

  it('keeps a note that has script markup as text in the page script', async () => {
    edit(
      'design.ts',
      '  watch: {',
      '  notes: { root: { body: "Old pages used <!--<script> and </script> here." } },\n  watch: {',
    )
    const { html } = await buildDesign(dir, { typecheck: false })
    const script = html.slice(html.indexOf('<script>', html.indexOf('id="sd-data"')))
    expect(script).not.toContain('<!--')
    expect(script.match(/<\/script/gi)).toHaveLength(1)
    expect(script).toContain('Old pages used')
  })

  it('refuses to build a design with problems', async () => {
    edit('ui.html', 'data-when="save.failed"', 'data-when="save.broken"')
    await expect(buildDesign(dir)).rejects.toThrow('"save.broken" is not a state path')
  })

  it('has no name of the product that the page came from', async () => {
    const { html } = await buildDesign(dir)
    expect(html).not.toMatch(/casefleet|casey|\bprd\b/i)
  })
})

describe('design build with a skillsaw livery', () => {
  /** Writes `.skillsaw/config.json` with this livery into `root` (default: above the design). */
  function livery(value: Record<string, string>, root = tmp) {
    mkdirSync(join(root, '.skillsaw'), { recursive: true })
    writeFileSync(join(root, '.skillsaw/config.json'), JSON.stringify({ livery: value }))
  }
  const brand = (html: string) =>
    /<(?:a|span) class="brand"[\s\S]*?<\/(?:a|span)>\s*<div class="bar-tools">/.exec(html)![0]

  it('keeps the Switchyard look when the repo has no livery', async () => {
    // The design is a repo of its own, so the search stops before the livery of this repo.
    mkdirSync(join(tmp, '.git'))
    const { html } = await buildDesign(dir, { typecheck: false })
    expect(brand(html)).toContain('href="https://ember-workbench.dev/switchyard/"')
    expect(brand(html)).toContain('<span class="brand-name">switchyard</span>')
    expect(brand(html)).not.toContain('brand-tag')
    expect(html).not.toContain('id="sd-livery"')
    // The theme button has the label of a skillsaw page; the script sets it to the theme.
    expect(html).toMatch(/<button type="button" class="theme-toggle" id="theme"[^>]*>/)
  })

  it('uses the name, the logo, the colours and the fonts of the livery', async () => {
    writeFileSync(
      join(tmp, 'logo.svg'),
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="8" height="8"/></svg>',
    )
    livery({
      name: 'Acme <Ops>',
      logo: 'logo.svg',
      accent: '#e11d48',
      accentDark: '#fb7185',
      fontSans: '"IBM Plex Sans", sans-serif',
      fontMono: '"IBM Plex Mono", monospace',
      fontsUrl: 'https://fonts.example.com/css?family=Plex',
    })
    const { html } = await buildDesign(dir, { typecheck: false })
    const bar = brand(html)
    expect(bar).toContain('Acme &#60;Ops&#62;')
    expect(bar).toContain('<rect width="8" height="8"/>')
    expect(bar).not.toMatch(/switchyard|onload|<script|<\?xml/)
    // As on a skillsaw page: the logo and the name only. The overline of the sheet gives the kind.
    expect(bar).not.toContain('brand-tag')
    expect(bar).toContain('<span class="brand-mark">')
    const css = /<style id="sd-livery">([\s\S]*?)<\/style>/.exec(html)![1]!
    expect(css).toContain('--sd-accent: #e11d48')
    expect(css).toContain('--sd-accent: #fb7185')
    expect(css).toContain('--sd-sans: "IBM Plex Sans", sans-serif')
    expect(css).toContain('--sd-mono: "IBM Plex Mono", monospace')
    // The page has no outside requests: the font stylesheet is not loaded.
    expect(html).not.toContain('fonts.example.com')
    expect(html).toMatch(/<link rel="icon" href="data:image\/svg\+xml;base64,/)
  })

  it('makes the dark accent from the accent, and shows a PNG logo with no name', async () => {
    writeFileSync(join(tmp, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    livery({ accent: '#0f766e', logo: 'logo.png' })
    const { html } = await buildDesign(dir, { typecheck: false })
    expect(brand(html)).toContain('<img alt="" src="data:image/png;base64,iVBORw==">')
    expect(html).toContain('--sd-accent: color-mix(in oklab, #0f766e 62%, #fff)')
    expect(html).not.toContain('--sd-sans: ')
  })

  it('stops at the repo root, so a livery above the repo does not apply', async () => {
    livery({ name: 'Outside', accent: '#e11d48' })
    mkdirSync(join(dir, '.git'))
    const { html } = await buildDesign(dir, { typecheck: false })
    expect(html).not.toContain('id="sd-livery"')
  })

  it('refuses a livery with a bad colour, a bad font list or a logo outside the repo', async () => {
    livery({ accent: 'red' })
    await expect(buildDesign(dir, { typecheck: false })).rejects.toThrow(
      '.skillsaw/config.json: livery.accent must be a colour such as #e11d48',
    )
    livery({ accent: '#e11d48', fontSans: 'Plex; } body { display: none' })
    await expect(buildDesign(dir, { typecheck: false })).rejects.toThrow(
      'livery.fontSans must be a list of font names',
    )
    livery({ accent: '#e11d48', logo: '../logo.svg' })
    await expect(buildDesign(dir, { typecheck: false })).rejects.toThrow(
      'livery.logo must be a path inside the repo',
    )
  })
})

describe('the examples in the guide', () => {
  const designs = fileURLToPath(new URL('../../../docs-app/designs', import.meta.url))

  it.each(['order', 'text-editor'])(
    '%s passes check, and has a row form',
    async name => {
      const result = await analyzeDesign(join(designs, name))
      expect(result.problems).toEqual([])
      expect(result.checks).toBeGreaterThanOrEqual(25)
      for (const id of ['drizzle', 'prisma', 'server'])
        expect(result.targets.find(t => t.id === id)!.source).not.toContain('has no')
    },
    60_000,
  )
})

describe('design check: more rules', () => {
  it('finds an event group entry that is not an event, and a via that names no event', async () => {
    edit(
      'design.ts',
      "      submit: { say: 'Save on the form' },",
      "      submit: { say: 'Save on the form' },\n      bogus: { say: 'x' },\n      other: { say: 'y', via: ['nope'] },",
    )
    const found = await problems()
    expect(found).toContain('events.bogus is not an event of the machine: give it via')
    expect(found).toContain('events.bogus: the machine has no method bogus')
    expect(found).toContain('events.other.via names "nope", which is not an event of the machine')
  })

  it('finds a data-text for no watch value, an input that sends no event, and a bad key', async () => {
    edit('ui.html', '<label>Name', '<b data-text="Nothing"></b><label>Name')
    edit(
      'design.ts',
      '    canEdit: {',
      "    other: { label: 'o', value: true, sends: 'ghost' },\n    canEdit: {",
    )
    edit('design.ts', 'keys: {},', "keys: { x: 'ghost' },")
    const found = await problems()
    expect(found).toContain('ui.html: data-text="Nothing" names no watch value')
    expect(found).toContain('inputs.other.sends names no event in design.ts')
    expect(found).toContain('keys.x names no event in design.ts')
  })

  it('finds a data-on pair with no event, and a UI with a script', async () => {
    edit('ui.html', '<label>Name', '<i data-on="click:ghost"></i><script></script><label>Name')
    const found = await problems()
    expect(found).toContain('"click:ghost" must be domEvent:event, with an event in design.ts')
    expect(found).toContain('ui.html has a script')
  })

  it('finds a UI that sends no events', async () => {
    edit('ui.html', /data-send="[a-z]+"/g, '')
    expect(await problems()).toContain('ui.html sends no events')
  })

  it('finds a changelog row that is not complete', async () => {
    edit('design.ts', "change: 'First draft.'", "change: ''")
    expect(await problems()).toContain('needs a YYYY-MM-DD date, an author and a change')
  })

  it('finds a tour that expects a state that is not there, and a step that throws', async () => {
    edit(
      'design.ts',
      "expect: { save: 'saving' },\n          emits",
      "expect: { save: 'gone' },\n          emits",
    )
    edit('design.ts', "send: 'saved',", "send: 'ghost',")
    const found = await problems()
    expect(found).toContain('expect names no state "save.gone"')
    expect(found).toContain('(ghost): no event ghost in design.ts')
  })
})

describe('the SCXML of a design', () => {
  it('writes a final state, an eventless transition and a transition with no target', async () => {
    edit('machine.ts', 'import { Machine,', 'import { always, Machine,')
    edit('machine.ts', "Save.of('failed')", "Save.of('failed', { final: true })")
    edit(
      'machine.ts',
      '  // Emitted events.',
      `  /** A user who cannot edit does not save. */
  @always({ from: Save.Saving, to: Save.Failed, guard: (m: ExampleMachine) => !m.canEdit })
  stop_() {}

  /** The user changes the text. */
  @transition({ from: Save.Idle })
  type() {}

  // Emitted events.`,
    )
    edit(
      'machine.ts',
      '  @region(Save) accessor',
      '  /** A field, not an event. */\n  @region(Save) accessor',
    )
    edit(
      'design.ts',
      "submit: { say: 'Save on the form' },",
      "submit: { say: 's' }, type: { say: 't' },",
    )
    const { scxml, problems, eventDocs } = await analyzeDesign(dir, { typecheck: false })
    expect(problems.filter(p => !p.startsWith('tour'))).toEqual([])
    expect(scxml).toContain('<final id="save.failed">')
    expect(scxml).toMatch(/<transition cond="[^"]+" target="save.failed" type="internal">/)
    expect(scxml).toContain('<transition event="type"/>')
    expect(eventDocs).not.toHaveProperty('save')
  })
})
