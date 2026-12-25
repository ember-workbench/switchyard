// The skillsaw livery of the repo, for the page of a design: the project name, the logo, the
// signal colours and the fonts in `livery` of `.skillsaw/config.json`. With no livery, the page
// keeps the Switchyard look. The page has no outside requests, so `fontsUrl` is not used.
import { existsSync, readFileSync } from 'node:fs'
import { isPlainObject, isString } from '@sindresorhus/is'
import { dirname, extname, isAbsolute, join, normalize } from 'node:path'
import { DesignError } from './analyze.js'

const CONFIG = '.skillsaw/config.json'
// The same checks as skillsaw, so that a livery that skillsaw accepts works here.
const HEX = /^#[0-9a-fA-F]{6}$/
const FONT = /^[\w\s"',.-]+$/
const IMAGES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** A livery, with each value checked. `root` is the folder that holds `.skillsaw/`. */
export interface Livery {
  root: string
  name?: string
  logo?: string
  accent?: string
  accentDark?: string
  fontSans?: string
  fontMono?: string
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

/** The folder of the nearest `.skillsaw/config.json` above `dir`, up to the root of the repo. */
function configRoot(dir: string): string | undefined {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, CONFIG))) return d
    if (existsSync(join(d, '.git')) || dirname(d) === d) return undefined
  }
}

function fail(key: string, why: string): never {
  throw new DesignError(`${CONFIG}: livery.${key} ${why}`)
}

/** The values of the keys that are in `keys`, when each one matches `re`. */
function checked<K extends 'accent' | 'accentDark' | 'fontSans' | 'fontMono'>(
  keys: readonly K[],
  value: (key: string) => string | undefined,
  [re, message]: [RegExp, string],
): Pick<Livery, K> {
  const out = {} as Pick<Livery, K>
  for (const key of keys) {
    const v = value(key)
    if (v !== undefined && !re.test(v)) fail(key, message)
    out[key] = v as Pick<Livery, K>[K]
  }
  return out
}

/** Checks the livery of the config, or throws a {@link DesignError} that names the bad key. */
function check(root: string, raw: Record<string, unknown>): Livery {
  const value = (key: string) => {
    const v = raw[key]
    if (v === undefined || v === '') return undefined
    if (!isString(v)) fail(key, 'must be a text')
    return v
  }
  const l: Livery = { root }
  Object.assign(
    l,
    checked(['accent', 'accentDark'], value, [HEX, 'must be a colour such as #e11d48']),
    checked(['fontSans', 'fontMono'], value, [FONT, 'must be a list of font names']),
  )
  const logo = value('logo')
  if (logo !== undefined) {
    const clean = normalize(logo)
    if (isAbsolute(clean) || clean.startsWith('..')) fail('logo', 'must be a path inside the repo')
    l.logo = clean
  }
  l.name = value('name')
  return l
}

/**
 * The livery of the repo that holds `dir`, or undefined when it has none. The search goes up
 * from `dir` and stops at the folder that has `.git`.
 */
export function findLivery(dir: string): Livery | undefined {
  const root = configRoot(dir)
  if (!root) return undefined
  let config: unknown
  try {
    config = JSON.parse(readFileSync(join(root, CONFIG), 'utf8'))
  } catch (e) {
    throw new DesignError(`${CONFIG}: ${(e as Error).message}`)
  }
  const raw = isPlainObject(config) ? config.livery : undefined
  return isPlainObject(raw) ? check(root, raw) : undefined
}

/** The text of an attribute value, with the character references that can hide a link scheme. */
const decoded = (value: string) =>
  value
    .replace(/&#x([0-9a-f]+);?/gi, (_all, hex: string) => fromCode(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_all, dec: string) => fromCode(Number(dec)))
    .replace(/&colon;/gi, ':')
    .replace(/&(?:Tab|NewLine);/gi, '')
const fromCode = (code: number) => (code <= 0x10ffff ? String.fromCodePoint(code) : '')

/** True for a `javascript:` link. A browser ignores control characters and spaces in the scheme. */
const isScriptLink = (value: string) =>
  /^["']?javascript:/i.test(decoded(value).replace(/[^!-~]/g, ''))

const cleanOnce = (svg: string) =>
  svg
    .replace(/<\?xml[^>]*\?>/gi, '')
    .replace(/<!doctype[^>]*>/gi, '')
    // An HTML parser ends a script at `</script` with any attributes.
    .replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, '')
    // `(?<![\s/])` starts a run of spaces at its first character only, so the time stays linear.
    .replace(/(["'])?(?<![\s/])[\s/]*(?<=[\s/"'])on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '$1')
    .replace(/(?:xlink:)?href\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (all, value: string) =>
      isScriptLink(value) ? '' : all,
    )

/** Removes the parts of an SVG that can run code: scripts, event attributes and script links. */
export function safeSvg(svg: string): string {
  // A removal can join the text around it into a new tag, so repeat until nothing changes.
  let before: string
  do {
    before = svg
    svg = cleanOnce(svg)
    // A parser also runs a script with no end tag. Remove such a tag only after the complete
    // scripts, so that a script that a removal makes is removed with its text.
    if (svg === before) svg = svg.replace(/<\/?script\b[^>]*>/gi, '')
  } while (svg !== before)
  return svg.trim()
}

/** The logo file as markup and as a data URI, or undefined when the file is absent or not an image. */
function logo(l: Livery): { markup: string; uri: string } | undefined {
  const file = l.logo ? join(l.root, l.logo) : ''
  if (!file || !existsSync(file)) return undefined
  const ext = extname(file).toLowerCase()
  if (ext === '.svg') {
    const svg = safeSvg(readFileSync(file, 'utf8'))
    return { markup: svg, uri: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` }
  }
  const mime = IMAGES[ext]
  if (!mime) return undefined
  const uri = `data:${mime};base64,${readFileSync(file).toString('base64')}`
  return { markup: `<img alt="" src="${uri}">`, uri }
}

/**
 * The brand of the top bar, with the markup of a skillsaw page: the mark, then the name. With a
 * livery that has a name or a logo: that name and logo, with no link. Else the Switchyard mark,
 * with a link to the Switchyard guide. The overline of the sheet gives the kind of the page.
 */
export function brandMarkup(l: Livery | undefined, switchyardLogo: string): string {
  const mark = l && logo(l)
  const markup = (svg: string, name: string) =>
    `${svg ? `<span class="brand-mark">${svg}</span>` : ''}${name ? `<span class="brand-name">${esc(name)}</span>` : ''}`
  if (l && (l.name || mark))
    return `<span class="brand">${markup(mark?.markup ?? '', l.name ?? '')}</span>`
  return `<a class="brand" href="https://ember-workbench.dev/switchyard/">${markup(switchyardLogo, 'switchyard')}</a>`
}

/** The colours of one theme: the accent, the accent for text and the soft accent for chips. */
function accentVars(accent: string, ink: string, soft: string): string {
  return [
    `--sd-accent: ${accent}`,
    `--sd-accent-ink: ${ink}`,
    `--sd-accent-soft: ${soft}`,
    `--sd-xml-tag: ${ink}`,
  ].join('; ')
}

/** The CSS declarations of the accent, for the light and the dark theme. */
function accentDeclarations(l: Livery): { light: string[]; dark: string[] } {
  if (!l.accent) return { light: [], dark: l.accentDark ? [`--sd-accent: ${l.accentDark}`] : [] }
  const a = l.accent
  const d = l.accentDark ?? `color-mix(in oklab, ${a} 62%, #fff)`
  return {
    light: [
      accentVars(a, `color-mix(in oklab, ${a} 78%, #000)`, `color-mix(in oklab, ${a} 14%, #fff)`),
    ],
    dark: [
      accentVars(
        d,
        `color-mix(in oklab, ${d} 55%, #fff)`,
        `color-mix(in oklab, ${d} 30%, #111a2e)`,
      ),
    ],
  }
}

/** The `:root` rules of the livery: the light values, and the dark ones for each way to ask. */
function liveryRules(light: string[], dark: string[]): string[] {
  const darkCss = dark.join('; ')
  return [
    light.length ? `:root { ${light.join('; ')} }` : '',
    darkCss
      ? `@media (prefers-color-scheme: dark) { :root:not([data-theme='light']) { ${darkCss} } }`
      : '',
    darkCss ? `:root[data-theme='dark'] { ${darkCss} }` : '',
  ].filter(Boolean)
}

/** The favicon and the style that put the livery on the page, or '' with no livery. */
export function liveryHead(l: Livery | undefined): string {
  if (!l) return ''
  const { light, dark } = accentDeclarations(l)
  if (l.fontSans) light.push(`--sd-sans: ${l.fontSans}`)
  if (l.fontMono) light.push(`--sd-mono: ${l.fontMono}`)
  const css = liveryRules(light, dark)
  const square = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${l.accent ?? '#4f46e5'}"/></svg>`
  const uri = logo(l)?.uri ?? `data:image/svg+xml;base64,${Buffer.from(square).toString('base64')}`
  return `<link rel="icon" href="${uri}" /><style id="sd-livery">${css.join('\n')}</style>`
}
