// Builds the page of a machine design: the template, the analysis and the page script, in one
// file with no outside requests.
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import {
  analyzeDesign,
  DesignError,
  isSafeLink,
  type Analysis,
  type AnalyzeOptions,
} from './analyze.js'
import { brandMarkup, findLivery, liveryHead } from './livery.js'
import { assets, contractModule, playerModule } from './paths.js'
import { screenResults, type RunSummary, type ScreenResult } from './run.js'

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

/** The Switchyard mark, for the page header. */
const LOGO =
  '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#4f46e5"/><path d="M14 44h14c8 0 8-24 18-24h6" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/><path d="M28 44h22" fill="none" stroke="#fde68a" stroke-width="6" stroke-linecap="round"/><circle cx="14" cy="44" r="5" fill="#f59e0b"/></svg>'

/** The page script, with the design, as one browser script. */
async function playerBundle(dir: string, legacy: boolean): Promise<string> {
  const result = await build({
    entryPoints: [playerModule],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    logLevel: 'silent',
    alias: { '@design': join(dir, 'design.ts'), '@switchyard-ts/cli/design': contractModule },
    // The design's imports resolve from the design; the page script's own, from this package.
    nodePaths: [join(dir, 'node_modules')],
    tsconfigRaw: {
      compilerOptions: { experimentalDecorators: legacy, useDefineForClassFields: !legacy },
    },
  })
  // esbuild writes `</script` as `<\/script`, and no `<!--` in code. A `<!--` in a string of the
  // design stays, and with a `<script` after it the HTML parser does not see the end of the
  // element. `<\x21--` is the same text to JavaScript, in a string and in a regular expression.
  const code = result.outputFiles[0]!.text.replaceAll('<!--', '<\\x21--')
  if (/<\/script/i.test(code))
    throw new DesignError('The page script contains </script>; it cannot be put in the page.')
  return code
}

/** A link for the page. `check` reports a link that is not safe; this is the last guard. */
function href(link: { label: string; href: string }): string {
  if (!isSafeLink(link.href))
    throw new DesignError(`links: "${link.href}" must be an http(s) URL or a relative path.`)
  return `<a href="${esc(link.href)}">${esc(link.label)}</a>`
}

/** The table rows of the transitions, with the reason of each. */
function transitionRows(result: Analysis): string {
  return result.graph.transitions
    .map(t => {
      const guard = t.guard ? ` <code>[${esc(t.guard)}]</code>` : ''
      const reason = result.reasons[`${t.event}@${t.source}`] ?? ''
      return `<tr><td><code>${esc(t.source || 'root')}</code></td><td><code>${esc(t.event)}</code>${guard}</td><td><code>${esc(t.target ?? '(stays)')}</code></td><td>${esc(reason)}</td></tr>`
    })
    .join('')
}

/** The table rows of the changelog. */
function changelogRows(log: Analysis['changelog']): string {
  return log
    .map(
      r =>
        `<tr><td class="num">${esc(r.date)}</td><td>${esc(r.author)}</td><td>${esc(r.change)}</td></tr>`,
    )
    .join('')
}

/** The chart, with the result of each screen on the state that it belongs to. */
function resultSvg(result: Analysis, screens: ScreenResult[]): string {
  const resultOf = new Map(screens.map(s => [s.state, s.result]))
  return result.svg
    .replace(/<style>.*?<\/style>/gs, '')
    .replace(/data-state="([^"]*)"/g, (all, id: string) =>
      resultOf.has(id) ? `${all} data-result="${resultOf.get(id)}"` : all,
    )
}

/** The analysis as the JSON that the page script reads. */
function pageData(result: Analysis): string {
  const {
    svg: _svg,
    problems: _problems,
    tours: _tours,
    machineClass: _class,
    source: _source,
    ...data
  } = result
  return JSON.stringify(data).replace(/</g, '\\u003c')
}

/** What a page needs, apart from the design folder. */
interface PageParts {
  dir: string
  result: Analysis
  bundle: string
  run: RunSummary | undefined
  screens: ScreenResult[]
  svg: string
}

/** The text of each `{{KEY}}` of the template. */
function pageValues({ dir, result, bundle, run, screens, svg }: PageParts): Record<string, string> {
  const livery = findLivery(dir)
  const states = (svg.match(/data-state="/g) ?? []).length
  const log = result.changelog
  return {
    TITLE: esc(result.title),
    NAME: esc(result.name),
    SUMMARY: esc(result.summary),
    STATUS_KEY: result.status.toLowerCase().replace(/ /g, '-'),
    STATUS: esc(result.status),
    OWNER: esc(result.owner),
    CREATED: esc(log[0]!.date),
    UPDATED: esc(log[log.length - 1]!.date),
    CHECKS: String(result.checks),
    COUNTS: `${states} states, ${result.graph.transitions.length} transitions`,
    LINKS: result.links.map(href).join(' ') || 'None',
    BRAND: brandMarkup(livery, LOGO),
    LIVERY: liveryHead(livery),
    UI: readFileSync(join(dir, 'ui.html'), 'utf8'),
    SVG: svg,
    TRANSITIONS: transitionRows(result),
    SCREENS: screens.map(screenRow).join(''),
    RUN: runLine(run, result),
    CHANGELOG: changelogRows(log),
    DATA: pageData(result),
    BUNDLE: bundle,
  }
}

/**
 * The page for a design, from its analysis and the page script. When the repo has a skillsaw
 * livery, the page uses its name, logo, colours and fonts.
 */
export function page(dir: string, result: Analysis, bundle: string, run?: RunSummary): string {
  const screens = run?.screens ?? screenResults(result)
  const values = pageValues({ dir, result, bundle, run, screens, svg: resultSvg(result, screens) })
  const template = readFileSync(join(assets, 'player.html'), 'utf8')
  for (const key of Object.keys(values))
    if (!template.includes(`{{${key}}}`)) throw new DesignError(`player.html has no {{${key}}}`)
  // One pass, so text that a value brings is not read as a placeholder.
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (all, key: string) => values[key] ?? all)
}

const pct = (ratio: number) => `${Math.round(ratio * 1000) / 10}%`

const WORDS: Record<ScreenResult['result'], (s: ScreenResult) => string> = {
  pass: s => `Matches, ${pct(s.ratio ?? 0)} of the pixels differ`,
  fail: s => `Does not match: ${s.note ?? `${pct(s.ratio ?? 0)} of the pixels differ`}`,
  reached: () => 'Reached, but no test compared the screen',
  missing: () => 'Not reached: no test reached this state',
  'not-run': () => 'Not run',
}

/** One row of the screens table: the state, its design and the result of the last run. */
function screenRow(s: ScreenResult): string {
  const design = s.ref
    ? /^https:/i.test(s.ref)
      ? `<a href="${esc(s.ref)}">${esc(s.ref)}</a>`
      : `<a href="${esc(s.ref)}"><code>${esc(s.ref)}</code></a><div class="sd-thumb"><iframe src="${esc(s.ref)}" title="The design of ${esc(s.state)}" loading="lazy" tabindex="-1"></iframe></div>`
    : s.why
      ? `No screen: ${esc(s.why)}`
      : 'No screen in design.ts'
  return `<tr data-result="${s.result}">
            <td><code>${esc(s.state)}</code></td><td class="sd-screen">${design}</td><td><span class="sd-result">${esc(WORDS[s.result](s))}</span></td></tr>`
}

/** The line above the screens table: the coverage of the last run, or how to add one. */
function runLine(run: RunSummary | undefined, result: Analysis): string {
  if (!run?.coverage)
    return `<p>No test run yet. Build with <code>switchyard design build --run &lt;report.json&gt;</code>, from the Playwright JSON report of a run that keeps the design checks and the traces.</p>`
  const { states, transitions, guards } = run.coverage
  const missing = [
    ...states.missing.map(s => `state not reached: ${s}`),
    ...transitions.missing.map(t => `transition not taken: ${t}`),
    ...guards.missing.map(g => `guard branch not run: ${g}`),
  ]
  const passed = run.screens.filter(s => s.result === 'pass').length
  const compared = run.screens.filter(s => s.ref).length
  return `<p class="sd-coverage">States <b>${states.covered} of ${states.total}</b> · Transitions <b>${transitions.covered} of ${transitions.total}</b> · Guard branches <b>${guards.covered} of ${guards.total}</b> · Screens that match <b>${passed} of ${compared}</b>, in ${esc(result.name)}</p>${
    missing.length
      ? `<ul class="sd-missing">${missing.map(m => `<li>${esc(m)}</li>`).join('')}</ul>`
      : ''
  }`
}

/** The page for the claude.ai host, which adds its own doctype and html element. */
export const artifactCopy = (html: string): string =>
  html.replace(/^\s*<!doctype html>\s*<html[^>]*>\s*/i, '').replace(/<\/html>\s*$/i, '')

/** Checks the design in `dir` and builds its page. A design with problems throws. */
export async function buildDesign(
  dir: string,
  options: AnalyzeOptions & { run?: (analysis: Analysis) => RunSummary } = {},
): Promise<{ html: string; analysis: Analysis; run?: RunSummary }> {
  dir = resolve(dir)
  const analysis = await analyzeDesign(dir, options)
  if (analysis.problems.length)
    throw new DesignError(analysis.problems.map(p => `- ${p}`).join('\n'))
  const run = options.run?.(analysis)
  const bundle = await playerBundle(dir, options.legacy ?? false)
  return { html: page(dir, analysis, bundle, run), analysis, ...(run ? { run } : {}) }
}
