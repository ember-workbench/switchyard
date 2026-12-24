// The page that `switchyard design build` writes, run in jsdom: its script sends the events of
// the design to the real machine and draws the result.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDesign, run } from '../src/index.js'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

interface Dom {
  window: Window & typeof globalThis
}
type JSDOMClass = new (html: string, options: object) => Dom
// jsdom has no types of its own here, so the import goes through a name that TypeScript does not follow.
const jsdom: string = 'jsdom'
const { JSDOM, VirtualConsole } = (await import(jsdom)) as {
  JSDOM: JSDOMClass
  VirtualConsole: new () => { on(event: string, f: (e: Error) => void): void }
}

const fixtures = dirname(fileURLToPath(new URL('./fixtures/fetch.ts', import.meta.url)))
let tmp: string
let dir: string

beforeEach(async () => {
  tmp = mkdtempSync(join(fixtures, '.tmp-player-'))
  dir = join(tmp, 'design')
  const words = ['--title', 'Form save', '--class', 'FormSaveMachine', '--owner', 'Test Owner']
  expect(await run(['design', 'new', dir, ...words], { write: () => {} })).toBe(0)
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

function edit(name: string, old: string, text: string) {
  const path = join(dir, name)
  const before = readFileSync(path, 'utf8')
  expect(before, `${name} has no ${old}`).toContain(old)
  writeFileSync(
    path,
    before.replace(old, () => text),
  )
}

/** Builds the design and runs its page. Gives what a person reads and does there. */
async function open() {
  const { html } = await buildDesign(dir, { typecheck: false })
  const errors: string[] = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', e => errors.push(e.message))
  const { window } = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    url: 'https://example.test/machine.html',
    beforeParse(w: Record<string, unknown>) {
      // What the page script uses and jsdom does not have.
      w['CSS'] = { escape: (s: string) => s.replace(/[^\w-]/g, '\\$&') }
      w['matchMedia'] = () => ({ matches: false, addEventListener() {} })
      const size = { get: () => ({ baseVal: { value: 100 } }) }
      const proto = (w['SVGSVGElement'] as { prototype: object }).prototype
      Object.defineProperties(proto, { width: size, height: size })
      const svg = (w['SVGElement'] as { prototype: object }).prototype
      Object.assign(svg, { getBBox: () => ({ x: 0, y: 0, width: 10, height: 10 }) })
    },
  })
  const { document } = window
  const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)]
  const text = (sel: string) => all(sel).map(el => el.textContent!.replace(/\s+/g, ' ').trim())
  return {
    errors,
    text,
    click: (sel: string) =>
      all(sel)[0]!.dispatchEvent(new window.MouseEvent('click', { bubbles: true })),
    key: (sel: string, key: string) =>
      all(sel)[0]!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true })),
    change(sel: string, checked: boolean) {
      ;(all(sel)[0] as HTMLInputElement).checked = checked
      all(sel)[0]!.dispatchEvent(new window.Event('change', { bubbles: true }))
    },
    state: () => all('[data-ui]')[0]!.getAttribute('data-state'),
    on: () => all('.sy-active').map(el => el.dataset['state']),
    has: (sel: string) => all(sel).length > 0,
    html: (sel: string) => all(sel)[0]!.innerHTML,
    log: () => text('#log-list .entry'),
  }
}

describe('the page of a design', () => {
  it('sends an event from the console and draws what it did', async () => {
    const page = await open()
    expect(page.errors).toEqual([])
    expect(page.state()).toBe('save.idle')
    page.click('.ev[data-ev=submit]')
    expect(page.state()).toBe('save.saving')
    expect(page.on()).toEqual(['save', 'save.saving'])
    expect(page.text('#now .is-region')).toEqual(['savesaving'])
    expect(page.log()).toEqual([
      expect.stringMatching(
        /^submit\(\)console ?save.idle → save.saving Save: .*save: idle → saving ?saveForm\(\) The app asks/,
      ),
    ])
    expect(page.has('[data-action=saveForm].is-fired')).toBe(true)
    page.click('.ev[data-ev=submit]')
    expect(page.log()[0]).toContain('No transition: no state that is on now handles submit.')
  })

  it('sends an event from the UI, and shows each part in its states', async () => {
    const page = await open()
    expect(page.has('p[data-when="save.saving"][hidden]')).toBe(true)
    page.click('[data-ui] [data-send=submit]')
    expect(page.has('p[data-when="save.saving"][hidden]')).toBe(false)
    page.click('[data-ui] [data-send=failed]')
    expect(page.state()).toBe('save.failed')
    expect(page.log().map(l => l.slice(0, 10))).toEqual(['failed()ui', 'submit()ui'])
  })

  it('draws the event that a machine without an input permits', async () => {
    const page = await open()
    expect(page.has('.ev[data-ev=submit].cannot')).toBe(false)
    page.change('#inputs [data-input=canEdit]', false)
    expect(page.has('.ev[data-ev=submit].cannot')).toBe(true)
    page.click('.ev[data-ev=submit]')
    expect(page.state()).toBe('save.idle')
    page.click('#reset')
    expect(page.log()).toEqual([])
    expect(page.has('.ev[data-ev=submit].cannot')).toBe(false)
  })

  it('shows the note of a state, with its transitions and the UI parts', async () => {
    const page = await open()
    page.click('.ev[data-ev=submit]')
    page.click('svg [data-state="save.saving"]')
    const [note] = page.text('#note')
    expect(note).toMatch(
      /^× save.saving on now saving The API saves the form. The API saves the form. The Save button is off. Transitions from here, and whysaved → save.idle/,
    )
    expect(note).toContain('2 parts show in this state')
    expect(page.has('.sd-linked')).toBe(true)
    page.click('[data-close-note]')
    expect(page.html('#note')).toBe('')
  })

  it('shows the XML with the live states, and each target', async () => {
    const page = await open()
    page.click('[data-tab=xml]')
    expect(page.text('#xml .ln.is-on')).toEqual(['<state id="save.idle">'])
    page.click('.ev[data-ev=submit]')
    expect(page.text('#xml .ln.is-on')).toEqual(['<state id="save.saving">'])
    expect(page.text('#xml .ln.is-last')).toHaveLength(1)
    expect(page.has('[data-xml-edge="save.idle|submit|save.saving"].is-last')).toBe(true)
    page.click('[data-tab=drizzle]')
    expect(page.text('#target')[0]).toContain('pgEnum')
    expect(page.text('#target-about')[0]).toContain('Drizzle table')
  })

  it('walks a tour, and marks each check', async () => {
    const page = await open()
    page.click('[data-tour="0"]')
    expect(page.text('#tour-count')).toEqual(['1 / 5'])
    expect(page.text('#tour-expect .pass')).toEqual(['✓ save is idle'])
    page.click('#tour-next')
    expect(page.text('#tour-expect .pass')).toEqual(['✓ save is saving', '✓ emits saveForm'])
    page.click('#tour-next')
    expect(page.state()).toBe('save.failed')
    page.click('#tour-back')
    expect(page.state()).toBe('save.saving')
    page.click('#tour-close')
    expect(page.has('#tour[hidden]')).toBe(true)
  })

  it('logs an event that sends other events, with what each one did', async () => {
    edit(
      'design.ts',
      "submit: { say: 'Save on the form' },",
      `submit: { say: 'Save on the form' },
      tryAndFail: {
        say: 'A save that fails',
        call: ctx => {
          ctx.send('submit')
          ctx.machine.failed()
        },
      },`,
    )
    const page = await open()
    page.click('.ev[data-ev=tryAndFail]')
    expect(page.errors).toEqual([])
    expect(page.state()).toBe('save.failed')
    const [outer, inner] = page.log()
    expect(outer).toMatch(/^tryAndFail\(\)console ?save.saving → save.failed/)
    expect(outer).toContain('save: idle → failed')
    expect(inner).toMatch(/^submit\(\)ui ?save.idle → save.saving/)
  })

  it('names the machine in the check of a tour when it has no regions', async () => {
    edit('machine.ts', 'Machine<{ save: Save }>', 'Machine<Save>')
    edit('machine.ts', '  @region(Save) accessor save!: Save\n', '')
    edit('machine.ts', ' region,', '')
    const design = readFileSync(join(dir, 'design.ts'), 'utf8')
    writeFileSync(join(dir, 'design.ts'), design.replaceAll('expect: { save:', "expect: { '':"))
    const ui = readFileSync(join(dir, 'ui.html'), 'utf8')
    writeFileSync(join(dir, 'ui.html'), ui.replaceAll('data-when="save.', 'data-when="'))
    const page = await open()
    page.click('[data-tour="0"]')
    expect(page.text('#tour-expect .pass')).toEqual(['✓ FormSaveMachine is idle'])
  })

  it('shows the error of an event that throws, and goes on', async () => {
    edit(
      'design.ts',
      "saved: { say: 'The API saved it' }",
      "saved: { say: 'The API saved it', call: () => { throw new Error('no API') } }",
    )
    edit('design.ts', "send: 'saved',\n          expect: { save: 'idle' },", '')
    const page = await open()
    page.click('.ev[data-ev=saved]')
    expect(page.text('#log-list .err')).toEqual(['no API'])
    page.click('.ev[data-ev=submit]')
    expect(page.state()).toBe('save.saving')
  })
})
