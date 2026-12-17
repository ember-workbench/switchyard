// ORM targets for the server: a Drizzle schema, a Prisma schema fragment, and a row codec that
// saves and restores the real machine. A row stores the active leaf state path of each column.
import { isFunction } from '@sindresorhus/is'
import type { MachineConfig, StateConfig } from '@switchyard-ts/core'

type MachineClass = (abstract new (...args: never[]) => unknown) & { toConfig(): MachineConfig }

/** The option that each ORM target has. */
export interface RecordOptions {
  /**
   * The name of the record, in PascalCase: `Order` for an `OrderMachine` class. The table, the
   * enums, the model and the row type get their names from it. The default is the machine name.
   */
  name?: string
}

/** The options of {@link toDrizzle}. */
export interface DrizzleOptions extends RecordOptions {
  /** The table name. The default is the record name in snake_case with an `s` at the end. */
  table?: string
  /** The database. The default is `'pg'`. */
  dialect?: 'pg' | 'sqlite' | 'mysql'
}

/** The options of {@link toPrisma}. */
export interface PrismaOptions extends RecordOptions {
  /** The model name. The default is the record name. */
  model?: string
}

/** The options of {@link toRowCodec}. */
export interface RowCodecOptions extends RecordOptions {
  /**
   * The values that a row holds. `'path'` (the default) is the state path, which Drizzle
   * returns. `'prisma'` is the enum identifier of {@link toPrisma}, which Prisma Client returns.
   */
  values?: 'path' | 'prisma'
}

interface Column {
  key: string
  /** Each leaf state path, relative to the column root, in document order. */
  values: string[]
  initial: string
  /** The values that are top-level final states. */
  final: string[]
}

interface Table {
  name: string
  /** True when each column is a parallel region. False for one `state` column. */
  regions: boolean
  columns: Column[]
}

const NO_COLUMN_FORM = {
  history: 'a history state has no column form; one column cannot store its record',
  parallel: 'a nested parallel state has no column form; one column stores one leaf',
} as const

const dotted = (a: string, b: string) => (a ? `${a}.${b}` : b)

/** Each leaf state path of a column root, in document order. */
function leafValues(root: StateConfig, prefix: string): string[] {
  const values: string[] = []
  const visit = (cfg: StateConfig, path: string) => {
    const id = path ? dotted(prefix, path) : prefix
    if (cfg.type === 'history' || cfg.type === 'parallel')
      throw new Error(`"${id}": ${NO_COLUMN_FORM[cfg.type]}`)
    const children = Object.entries(cfg.states ?? {})
    if (!children.length && path) values.push(path)
    for (const [k, c] of children) visit(c, dotted(path, k))
  }
  visit(root, '')
  return values
}

/** The path of the leaf that the column starts in. */
function initialLeaf(root: StateConfig): string {
  let initial = ''
  for (let cfg = root; Object.keys(cfg.states ?? {}).length;) {
    const k = cfg.initial ?? Object.keys(cfg.states!)[0]!
    initial = initial ? `${initial}.${k}` : k
    cfg = cfg.states![k]!
  }
  return initial
}

function columnOf(root: StateConfig, at: { key: string; prefix: string; name: string }): Column {
  const { key, prefix, name } = at
  const values = leafValues(root, prefix)
  if (!values.length) throw new Error(`"${prefix || name}" has no states`)
  const final = Object.keys(root.states ?? {}).filter(k => root.states![k]!.type === 'final')
  return { key, values, initial: initialLeaf(root), final }
}

function tableOf(input: MachineClass | MachineConfig, record?: string): Table {
  const config = isFunction(input) ? input.toConfig() : input
  const name = identifier(record ?? (isFunction(input) ? input.name : 'Machine'))
  const regions = config.type === 'parallel'
  const columns = regions
    ? Object.entries(config.states ?? {}).map(([k, c]) => columnOf(c, { key: k, prefix: k, name }))
    : [columnOf(config, { key: 'state', prefix: '', name })]
  if (regions && columns.some(c => c.key === 'id'))
    throw new Error('A region cannot have the name "id": "id" is the primary key of the row')
  return { name, regions, columns }
}

// A name goes into the generated source as it is, so it must not be able to end a comment or
// a declaration.
function identifier(name: string): string {
  if (!/^[A-Za-z_$][\w$]*$/.test(name))
    throw new Error(`The name ${JSON.stringify(name)} must be an identifier, for example Order`)
  return name
}

const snake = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toLowerCase()
const camel = (s: string) =>
  s.replace(/[^A-Za-z0-9$]+(.)?/g, (_m, c: string = '') => c.toUpperCase())
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const quote = (s: string) => `'${s.replace(/[\\']/g, '\\$&')}'`
const property = (s: string) => (/^[A-Za-z_$][\w$]*$/.test(s) ? s : quote(s))
const header = (name: string) => `// Generated by @switchyard-ts/interop from the ${name} machine.`

/** The Prisma enum identifier of each value. Prisma permits only letters, digits and `_`. */
function identifiers(values: string[]): Map<string, string> {
  const out = new Map<string, string>()
  const taken = new Map<string, string>()
  for (const value of values) {
    const id = value.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(?![A-Za-z])/, 's')
    if (taken.has(id))
      throw new Error(`States "${taken.get(id)}" and "${value}" map to one Prisma name "${id}"`)
    taken.set(id, value)
    out.set(value, id)
  }
  return out
}

/**
 * The TypeScript source of a Drizzle schema for a machine: one enum for each state column, and
 * one table with an `id` and the state columns.
 *
 * A machine with `@region` fields has one column for each region. Other machines have one
 * `state` column. A column stores the active leaf state path in its region (nested states
 * have `.` between them: `paid.shipped`). The enum lists every leaf path, and the column
 * default is the initial leaf. `pg` writes a `pgEnum`, `mysql` a `mysqlEnum` column, and
 * `sqlite` a `text` column with an `enum`.
 *
 * Throws for a machine with a history state or a nested parallel state: one column cannot
 * store them.
 */
export function toDrizzle(input: MachineClass | MachineConfig, options: DrizzleOptions = {}) {
  const { name, columns } = tableOf(input, options.name)
  const dialect = options.dialect ?? 'pg'
  const table = options.table ?? `${snake(name)}s`
  const enumOf = (c: Column) => camel(`${lower(name)} ${c.key}`)
  const list = (c: Column) => `[${c.values.map(quote).join(', ')}]`
  const [imports, tableFn, id] = {
    pg: ['pgEnum, pgTable, serial', 'pgTable', "serial('id').primaryKey()"],
    sqlite: [
      'integer, sqliteTable, text',
      'sqliteTable',
      "integer('id').primaryKey({ autoIncrement: true })",
    ],
    mysql: ['mysqlEnum, mysqlTable, serial', 'mysqlTable', "serial('id').primaryKey()"],
  }[dialect]

  const lines = [header(name), `import { ${imports} } from 'drizzle-orm/${dialect}-core'`, '']
  for (const c of columns)
    lines.push(
      dialect === 'pg'
        ? `export const ${enumOf(c)} = pgEnum(${quote(`${snake(name)}_${snake(c.key)}`)}, ${list(c)})`
        : `export const ${enumOf(c)} = ${list(c)} as const`,
      '',
    )
  lines.push(`export const ${camel(table)} = ${tableFn}(${quote(table)}, {`, `  id: ${id},`)
  for (const c of columns) {
    const db = quote(snake(c.key))
    const type = {
      pg: `${enumOf(c)}(${db})`,
      sqlite: `text(${db}, { enum: ${enumOf(c)} })`,
      mysql: `mysqlEnum(${db}, ${enumOf(c)})`,
    }[dialect]
    lines.push(`  ${property(c.key)}: ${type}.notNull().default(${quote(c.initial)}),`)
  }
  lines.push('})', '')
  return lines.join('\n')
}

/**
 * A `schema.prisma` fragment for a machine: one `enum` for each state column, and one `model`
 * with an `id` and the state columns. The columns follow the same rule as {@link toDrizzle}.
 *
 * A Prisma enum member is an identifier. A state path that is not an identifier gets one
 * (`paid.shipped` becomes `paid_shipped`), with `@map("paid.shipped")` for the database value.
 * Prisma Client returns the identifier, so use `toRowCodec(machine, { values: 'prisma' })`.
 *
 * Throws for a history state, a nested parallel state, or two paths with one identifier.
 */
export function toPrisma(input: MachineClass | MachineConfig, options: PrismaOptions = {}) {
  const { name, columns } = tableOf(input, options.name)
  const model = identifier(options.model ?? name)
  const lines: string[] = []
  const fields: string[] = []
  for (const c of columns) {
    const ids = identifiers(c.values)
    const type = upper(camel(`${model} ${c.key}`))
    lines.push(`enum ${type} {`)
    for (const [value, id] of ids)
      lines.push(`  ${id}${id === value ? '' : ` @map(${JSON.stringify(value)})`}`)
    lines.push('}', '')
    const field = camel(c.key)
    const db = snake(c.key)
    fields.push(
      `  ${field} ${type} @default(${ids.get(c.initial)})${db === field ? '' : ` @map("${db}")`}`,
    )
  }
  lines.push(`model ${model} {`, '  id Int @id @default(autoincrement())', ...fields, '}', '')
  return lines.join('\n')
}

/**
 * The TypeScript source of a row codec for the server. The source has no imports. It exports
 * a `<Machine>Row` type with the state columns, `toRow(machine)`, and `fromRow(machine, row)`.
 *
 * `fromRow` calls `restore()` on the machine that you give it, so the server sends events to
 * the real machine: read the row, call `fromRow(new Order(), row)`, send the event, then write
 * `toRow(machine)`. `restore()` runs no entry actions, and it starts the timers and invokes of
 * the active states. Give `fromRow` a machine that did not start: a machine that started ran
 * the entry actions of its initial states.
 *
 * The row stores only the active states. It does not store the `static persist` fields or
 * child actors; set them on the machine that `fromRow` returns.
 *
 * With `values: 'prisma'`, the row has the field names and the enum identifiers of
 * {@link toPrisma}, as Prisma Client returns them.
 *
 * Throws for a machine with a history state or a nested parallel state: one column cannot
 * store them. The generated `fromRow` throws for a row value that is not a state.
 */
export function toRowCodec(input: MachineClass | MachineConfig, options: RowCodecOptions = {}) {
  const { name, regions, columns } = tableOf(input, options.name)
  // Each column: the state path of each row value.
  const paths = columns.map(c => {
    const ids = options.values === 'prisma' ? identifiers(c.values) : undefined
    return new Map(c.values.map(v => [ids?.get(v) ?? v, v]))
  })
  // The key of each column in a row: the region name, or the Prisma field name.
  const key = (c: Column) => property(options.values === 'prisma' ? camel(c.key) : c.key)
  const record = (entry: (c: Column, i: number) => string) =>
    columns.map((c, i) => `  ${key(c)}: ${entry(c, i)},`).join('\n')
  const rowOf = (i: number, values: string[]) =>
    [...paths[i]!].filter(([, path]) => values.includes(path)).map(([row]) => quote(row))

  return `${header(name)}

/** The state columns of one ${name} row. */
export type ${name}Row = {
${columns.map((c, i) => `  ${key(c)}: ${rowOf(i, c.values).join(' | ')}`).join('\n')}
}

/** The part of a Switchyard snapshot that a row stores. */
type Snapshot = { status?: 'idle' | 'active' | 'done' | 'stopped'; configuration: string[] }

// Each column: the state path of each row value.
const COLUMNS: Record<string, Record<string, string>> = {
${record((_c, i) => `{ ${[...paths[i]!].map(([row, path]) => `${property(row)}: ${quote(path)}`).join(', ')} }`)}
}

// Each column: the row values that are final states. The machine is done when each column has one.
const FINAL: Record<string, string[]> = {
${record((c, i) => `[${rowOf(i, c.final).join(', ')}]`)}
}

// Each column: the region whose name starts each state path. Empty for one \`state\` column.
const REGIONS: Record<string, string> = {
${regions ? record(c => quote(c.key)) : ''}
}

${rowCodecRuntime(name)}`
}

/** The `toRow` and `fromRow` source: it is the same for each machine, but the row type. */
function rowCodecRuntime(name: string): string {
  return `/** The row of a machine: the active leaf state of each column. */
export function toRow(machine: { snapshot(): Snapshot }): ${name}Row {
  const { configuration } = machine.snapshot()
  const row: Record<string, string> = {}
  for (const [column, paths] of Object.entries(COLUMNS)) {
    const region = REGIONS[column]
    const prefix = region === undefined ? '' : \`\${region}.\`
    const leaf = configuration.find(path => path.startsWith(prefix))?.slice(prefix.length)
    const value = Object.keys(paths).find(key => paths[key] === leaf)
    if (value === undefined)
      throw new Error(\`Column "\${column}" cannot store the state "\${leaf}"\`)
    row[column] = value
  }
  return row as ${name}Row
}

/** Puts a machine that did not start in the states of a row. No entry action runs. */
export function fromRow<M extends { restore(snapshot: Snapshot): unknown }>(
  machine: M,
  row: ${name}Row,
): M {
  const values: Record<string, string> = row
  const configuration = Object.entries(COLUMNS).map(([column, paths]) => {
    const value = values[column] ?? ''
    const path = Object.hasOwn(paths, value) ? paths[value] : undefined
    if (path === undefined)
      throw new Error(\`Column "\${column}" has the unknown state "\${values[column]}"\`)
    const region = REGIONS[column]
    return region === undefined ? path : \`\${region}.\${path}\`
  })
  const done = Object.entries(FINAL).every(([column, final]) =>
    final.includes(values[column] ?? ''),
  )
  machine.restore({ status: done ? 'done' : 'active', configuration })
  return machine
}
`
}
