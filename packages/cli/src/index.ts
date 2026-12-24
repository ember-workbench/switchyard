// The switchyard command's engine: load machine modules, render or convert them.
import { isFunction } from '@sindresorhus/is'
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { parseArgs } from 'node:util'
import type { MachineConfig } from '@switchyard-ts/core'
import {
  describeInterface,
  interfaceToMermaid,
  toDot,
  toGraph,
  toMermaid,
  toSvg,
  type MachineClass,
} from '@switchyard-ts/graph'
import {
  fromScxml,
  toClassSource,
  toScxml,
  toXState,
  type XStateNode,
} from '@switchyard-ts/interop'
import { importModule, type ImportOptions } from './bundle.js'

export type { ImportOptions } from './bundle.js'
import { DesignError } from './design/analyze.js'
import { design } from './design/commands.js'

export {
  analyzeDesign,
  DesignError,
  type Analysis,
  type AnalyzeOptions,
  type DesignTarget,
  type TourResult,
} from './design/analyze.js'
export { artifactCopy, buildDesign } from './design/page.js'
export { toGherkin } from './design/gherkin.js'
export {
  readRun,
  screenResults,
  type Match,
  type RunSummary,
  type ScreenResult,
} from './design/run.js'

/** Options for {@link loadMachines} and {@link render}. */
export type LoadOptions = Pick<ImportOptions, 'legacy' | 'watch'>

/** Compiles and imports a TypeScript module; returns its Machine class exports by name. */
export async function loadMachines(file: string, options: LoadOptions = {}) {
  const module = await importModule(file, options)
  const machines = new Map<string, MachineClass>()
  for (const [name, value] of Object.entries(module))
    if (
      isFunction(value) &&
      isFunction((value as Partial<MachineClass>).toConfig) &&
      value.name !== 'Machine'
    )
      machines.set(name, value as MachineClass)
  return machines
}

/**
 * Each Machine class's method parameter lists, read from the source with the TypeScript
 * compiler (an optional peer): `{ Fetch: { fetch: '(url: string)' } }`.
 */
export async function eventSignatures(
  file: string,
): Promise<Record<string, Record<string, string>>> {
  const ts = (await import('typescript')).default
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const out: Record<string, Record<string, string>> = {}
  sf.forEachChild(node => {
    if (!ts.isClassDeclaration(node) || !node.name) return
    const methods: Record<string, string> = {}
    for (const m of node.members) {
      if (!ts.isMethodDeclaration(m) || !ts.isIdentifier(m.name)) continue
      methods[m.name.text] = `(${m.parameters.map(p => p.getText(sf)).join(', ')})`
    }
    if (Object.keys(methods).length) out[node.name.text] = methods
  })
  return out
}

/**
 * What {@link render} produces: a chart (`mermaid`, `dot`, `svg`), the machine's interface as a
 * Mermaid class diagram with its events' payload types (`interface`), or a definition for
 * another tool (`xstate` JSON, `scxml`).
 */
export type DiagramFormat = 'mermaid' | 'dot' | 'svg' | 'interface' | 'xstate' | 'scxml'

/** The machine class to draw: the export that the options name, else the first. */
function pickMachine(
  file: string,
  machines: Map<string, MachineClass>,
  exportName: string | undefined,
): [MachineClass, string] {
  const name = exportName ?? [...machines.keys()][0]
  const Class = name ? machines.get(name) : undefined
  if (!Class || !name)
    throw new Error(
      `${file} has no Machine export${exportName ? ` "${exportName}"` : 's'} (found: ${[...machines.keys()].join(', ') || 'none'})`,
    )
  return [Class, name]
}

async function interfaceText(Class: MachineClass, name: string, file: string): Promise<string> {
  const signatures = extname(file) === '.ts' ? (await eventSignatures(file))[Class.name] : undefined
  return interfaceToMermaid(describeInterface(Class, name), signatures)
}

/** One machine of a module as text: a diagram, or xstate/SCXML. */
export async function render(
  file: string,
  format: DiagramFormat,
  options: LoadOptions & { exportName?: string } = {},
) {
  const machines = await loadMachines(file, options)
  const [Class, name] = pickMachine(file, machines, options.exportName)
  switch (format) {
    case 'mermaid':
      return toMermaid(toGraph(Class, name))
    case 'dot':
      return toDot(toGraph(Class, name))
    case 'svg':
      return `${await toSvg(toGraph(Class, name))}\n`
    case 'xstate':
      return `${JSON.stringify(toXState(Class, name), null, 2)}\n`
    case 'scxml':
      return toScxml(Class, name)
    case 'interface':
      return interfaceText(Class, name, file)
    default:
      throw new Error(
        `"${String(format)}" is not a format: use mermaid, dot, svg, interface, xstate or scxml`,
      )
  }
}

/** An xstate JSON or SCXML file as decorated-class source. */
export function importSource(file: string, name?: string): string {
  const text = readFileSync(file, 'utf8')
  let json: XStateNode
  if (extname(file) === '.scxml' || text.trimStart().startsWith('<')) {
    // Codegen needs structure only; conds become getter stubs named after them.
    const anyGuard = new Proxy({}, { get: () => () => false })
    json = methodEvents(
      toXState(fromScxml(text, { guards: anyGuard }) as MachineConfig, name ?? 'machine'),
    )
  } else json = JSON.parse(text) as XStateNode
  return toClassSource(json, name)
}

// SCXML import writes `open` as `open open.*` (prefix matching). As a class, the event is the
// method `open`; a dotted `open.x` event cannot be a method call anyway.
function methodEvents(node: XStateNode): XStateNode {
  return {
    ...node,
    ...(node.on
      ? {
          on: Object.fromEntries(
            Object.entries(node.on).map(([k, v]) => [k.replace(/^(\S+) \1\.\*$/, '$1'), v]),
          ),
        }
      : {}),
    ...(node.states
      ? {
          states: Object.fromEntries(
            Object.entries(node.states).map(([k, v]) => [k, methodEvents(v)]),
          ),
        }
      : {}),
  }
}

const USAGE = `Usage: switchyard <command> <file> [options]

Commands:
  diagram <module.ts>   Draw a machine: --format mermaid (default) | dot | svg | interface
  export <module.ts>    Convert a machine: --format xstate (default) | scxml
  import <file>         Generate a decorated class from xstate JSON or SCXML (--name Class)
  design new <dir>      Start a machine design: --title 'Name' --class NameMachine --owner 'Who'
                        (--date YYYY-MM-DD for the first changelog row; the default is today)
  design check <dir>    Type-check a design, check its words and run its tours
  design build <dir>    Write <dir>/machine.html, one page that runs the machine
                        (--out <file>, --artifact <file> for the claude.ai copy,
                        --run <report.json> for the results of a Playwright run)
  design gherkin <dir>  Write each tour as a Gherkin scenario (--subject 'name', --out <file>)
  add <parts...>        Copy the source of a part into your Ember app (see add --help)
  list                  Show the parts that add can copy
  --version             Show the version

Options:
  --export <Name>       Which Machine export to use (default: the first)
  --legacy              Compile decorators with legacy semantics, as Ember apps do
`

const parse = (argv: string[]) =>
  parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      format: { type: 'string' },
      export: { type: 'string' },
      name: { type: 'string' },
      legacy: { type: 'boolean' },
      title: { type: 'string' },
      class: { type: 'string' },
      owner: { type: 'string' },
      date: { type: 'string' },
      out: { type: 'string' },
      artifact: { type: 'string' },
      run: { type: 'string' },
      subject: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
type Parsed = ReturnType<typeof parse>
type Out = { write(s: string): void }

/** `switchyard design <sub> <dir>`. */
async function runDesign({ values, positionals }: Parsed, out: Out): Promise<number> {
  const [, sub, dir] = positionals
  if (!sub || !dir) {
    out.write(USAGE)
    return 1
  }
  try {
    out.write(await design(sub, dir, values))
    return 0
  } catch (error) {
    if (!(error instanceof DesignError)) throw error
    out.write(`${error.message}\n`)
    return 1
  }
}

/** The text of `diagram` or `export` for one file. */
async function convert(command: string, file: string, values: Parsed['values']): Promise<string> {
  const format = (values.format ?? (command === 'diagram' ? 'mermaid' : 'xstate')) as DiagramFormat
  const allowed =
    command === 'diagram' ? ['mermaid', 'dot', 'svg', 'interface'] : ['xstate', 'scxml']
  if (!allowed.includes(format)) throw new Error(`--format must be one of ${allowed.join(', ')}`)
  return render(file, format, {
    legacy: values.legacy ?? false,
    ...(values.export ? { exportName: values.export } : {}),
  })
}

const isCommand = (command: string | undefined): command is string =>
  ['diagram', 'export', 'import'].includes(command ?? '')

/** Runs `diagram`, `export` or `import` and writes the text, or the message of an error. */
async function runConvert(
  positionals: string[],
  values: Parsed['values'],
  out: Out,
): Promise<number> {
  const [command, file] = positionals as [string, string]
  try {
    out.write(
      command === 'import' ? importSource(file, values.name) : await convert(command, file, values),
    )
    return 0
  } catch (error) {
    out.write(`switchyard: ${(error as Error).message}\n`)
    return 1
  }
}

/** The CLI, testable: returns the exit code and writes to `out`. */
export async function run(argv: string[], out: { write(s: string): void }): Promise<number> {
  let parsed: Parsed
  try {
    parsed = parse(argv)
  } catch (error) {
    out.write(`${(error as Error).message}\n\n${USAGE}`)
    return 1
  }
  const { values, positionals } = parsed
  if (values.help) {
    out.write(USAGE)
    return 0
  }
  if (positionals[0] === 'design') return runDesign(parsed, out)
  if (!positionals[1] || !isCommand(positionals[0])) {
    out.write(USAGE)
    return 1
  }
  return runConvert(positionals, values, out)
}
