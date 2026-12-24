// `switchyard design new|check|build`.
import { isString } from '@sindresorhus/is'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { analyzeDesign, DESIGN_FILES, DesignError, type Analysis } from './analyze.js'
import { toGherkin } from './gherkin.js'
import { artifactCopy, buildDesign } from './page.js'
import { readRun, type RunSummary } from './run.js'
import { assets } from './paths.js'

/** The flags of the design commands. */
export interface DesignFlags {
  title?: string
  class?: string
  owner?: string
  date?: string
  out?: string
  artifact?: string
  legacy?: boolean
  /** A Playwright JSON report, for the results on the page. */
  run?: string
  /** The name of the harness in the Gherkin steps. */
  subject?: string
}

function dateFlag(date = new Date().toISOString().slice(0, 10)): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new DesignError('--date must be YYYY-MM-DD.')
  return date
}

/** The flags that `design new` needs, checked. */
function newDesignFlags(flags: DesignFlags): {
  title: string
  cls: string
  owner: string
  date: string
} {
  const { title, owner } = flags
  const cls = flags.class
  if (!title || !cls || !owner)
    throw new DesignError('design new needs --title, --class and --owner.')
  if (!/^[A-Z][A-Za-z0-9]*Machine$/.test(cls))
    throw new DesignError(
      '--class must be a PascalCase name that ends in Machine, for example UploadMachine.',
    )
  return { title, cls, owner, date: dateFlag(flags.date) }
}

/** The words go into source text (a string and a comment), so they cannot end one. */
function checkWords(title: string, owner: string): void {
  // A quote, a backslash, a line break and `*/` end a string or a comment.
  for (const [flag, value] of [
    ['--title', title],
    ['--owner', owner],
  ] as const)
    if (!/^[\p{L}\p{N} .,:()&+_-]+$/u.test(value))
      throw new DesignError(
        `${flag} can have letters, digits, spaces and . , : ( ) & + _ - only. Change the words in design.ts later.`,
      )
}

/** Starts a design from the template. */
export function newDesign(dir: string, flags: DesignFlags): string {
  const { title, cls, owner, date } = newDesignFlags(flags)
  if (existsSync(dir) && readdirSync(dir).length)
    throw new DesignError(`${dir} is not empty. Use a new folder.`)
  checkWords(title, owner)
  mkdirSync(dir, { recursive: true })
  for (const name of DESIGN_FILES)
    writeFileSync(
      join(dir, name),
      readFileSync(join(assets, 'template', name), 'utf8')
        .replaceAll('ExampleMachine', cls)
        .replaceAll('{{TITLE}}', title)
        .replaceAll('{{OWNER}}', owner)
        .replaceAll('{{DATE}}', date),
    )
  return `${dir}: ${DESIGN_FILES.join(', ')}. Write the tours first, then the model.\n`
}

/** The problems of an analysis as one error, when it has any. */
function failOnProblems(problems: string[]): void {
  if (problems.length) throw new DesignError(problems.map(p => `- ${p}`).join('\n'))
}

async function designCheck(dir: string, legacy: boolean): Promise<string> {
  const result = await analyzeDesign(dir, { legacy })
  failOnProblems(result.problems)
  const tours = result.tours.length
  return `${dir}: no problems, ${result.checks} checks pass in ${tours} tour${tours === 1 ? '' : 's'}\n`
}

async function designGherkin(dir: string, flags: DesignFlags, legacy: boolean): Promise<string> {
  const analysis = await analyzeDesign(dir, { legacy, typecheck: false })
  failOnProblems(analysis.problems)
  const text = toGherkin(analysis, flags.subject ?? analysis.title.toLowerCase())
  if (!flags.out) return text
  const out = resolve(flags.out)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, text)
  return `${out}: ${analysis.source.tours?.length ?? 0} scenarios\n`
}

/** Copies the screen files of a design next to a page in another folder. Says what it copied. */
function copyScreens(dir: string, out: string, analysis: Analysis): string {
  // The page links each screen by its path from the design folder, so the files go with it.
  if (dirname(out) === dir) return ''
  const files = new Set(
    Object.values(analysis.screens)
      .filter((s): s is string => isString(s) && !/^https:/i.test(s))
      .map(s => s.replace(/[#?].*$/, '')),
  )
  for (const file of files) {
    mkdirSync(dirname(join(dirname(out), file)), { recursive: true })
    copyFileSync(join(dir, file), join(dirname(out), file))
  }
  return files.size
    ? `${files.size} screen file${files.size === 1 ? '' : 's'} copied next to the page\n`
    : ''
}

/** The lines about the screens and the coverage of a run. */
function runSummaryText(run: RunSummary): string {
  const count = (r: string) => run.screens.filter(s => s.result === r).length
  const screens = `screens: ${count('pass')} match, ${count('fail')} fails, ${count('missing')} not reached\n`
  return run.coverage ? `${screens}${String(run.coverage).split('\n')[0]}\n` : screens
}

async function designBuild(dir: string, flags: DesignFlags, legacy: boolean): Promise<string> {
  const runFile = flags.run ? resolve(flags.run) : undefined
  const { html, analysis, run } = await buildDesign(dir, {
    legacy,
    ...(runFile ? { run: (a: Parameters<typeof readRun>[1]) => readRun(runFile, a) } : {}),
  })
  const out = resolve(flags.out ?? join(dir, 'machine.html'))
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, html)
  let said = `${out}: ${Math.round(html.length / 1024)} KB, ${analysis.checks} checks pass\n`
  said += copyScreens(dir, out, analysis)
  if (run) said += runSummaryText(run)
  if (flags.artifact) {
    const copy = resolve(flags.artifact)
    mkdirSync(dirname(copy), { recursive: true })
    writeFileSync(copy, artifactCopy(html))
    said += `${copy}: the artifact copy\n`
  }
  return said
}

/** Runs one design command; returns what to print. Throws a {@link DesignError} on a problem. */
export async function design(sub: string, dir: string, flags: DesignFlags): Promise<string> {
  dir = resolve(dir)
  const legacy = flags.legacy ?? false
  if (sub === 'new') return newDesign(dir, flags)
  if (sub === 'check') return designCheck(dir, legacy)
  if (sub === 'gherkin') return designGherkin(dir, flags, legacy)
  if (sub === 'build') return designBuild(dir, flags, legacy)
  throw new DesignError(`design ${sub}: use new, check, build or gherkin.`)
}
