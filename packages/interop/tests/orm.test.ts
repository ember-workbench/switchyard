import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Machine, region, State, transition, type MachineConfig } from '@switchyard-ts/core'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { toDrizzle, toPrisma, toRowCodec } from '../src/index.js'

// --- a single-root machine with nested states, and a machine with two parallel regions ------

class Fulfilment extends State {
  declare private readonly brand: never
  static Packing = Fulfilment.of('packing')
  static Shipped = Fulfilment.of('shipped')
}

class OrderState extends State<Fulfilment> {
  declare private readonly brand: never
  static Pending = OrderState.of('pending')
  static OnHold = OrderState.of('on-hold')
  static Paid = OrderState.of('paid', { children: Fulfilment })
  static Done = OrderState.of('done', { final: true })
}

class Order extends Machine<OrderState> {
  @transition({ from: OrderState.Pending, to: OrderState.OnHold })
  hold() {}

  @transition({ from: OrderState.Pending, to: OrderState.Paid })
  pay() {}

  @transition({ from: Fulfilment.Packing, to: Fulfilment.Shipped })
  ship() {}

  @transition({ from: OrderState.Paid, to: OrderState.Done })
  close() {}
}

class Toggle extends State {
  declare private readonly brand: never
  static Off = Toggle.of('off')
  static On = Toggle.of('on')
}

class Align extends State {
  declare private readonly brand: never
  static Left = Align.of('left')
  static Center = Align.of('center')
}

class Editor extends Machine<{ bold: Toggle; textAlign: Align }> {
  @region(Toggle) accessor bold!: Toggle
  @region(Align) accessor textAlign!: Align

  @transition({ in: 'bold', from: Toggle.Off, to: Toggle.On })
  embolden() {}

  @transition({ in: 'textAlign', from: Align.Left, to: Align.Center })
  center() {}
}

// --- the TypeScript compiler, on generated source -------------------------------------------

const here = dirname(fileURLToPath(import.meta.url))

/** The type errors of `source`, as if it is a file in this directory. */
function typeErrors(source: string): string[] {
  const file = join(here, '__generated__.ts')
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    noUnusedLocals: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
  }
  const host = ts.createCompilerHost(options)
  const { fileExists, readFile, getSourceFile } = host
  host.fileExists = f => f === file || fileExists(f)
  host.readFile = f => (f === file ? source : readFile(f))
  host.getSourceFile = (f, ...rest) =>
    f === file ? ts.createSourceFile(f, source, ts.ScriptTarget.ES2022) : getSourceFile(f, ...rest)
  return ts
    .getPreEmitDiagnostics(ts.createProgram([file], options, host))
    .map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
}

interface Codec {
  toRow(machine: Machine<unknown>): Record<string, string>
  fromRow<M extends Machine<unknown>>(machine: M, row: Record<string, string>): M
}

/** Runs generated codec source and returns its exports. */
function evaluate(source: string): Codec {
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  new Function('exports', js)(exports)
  return exports as Codec
}

const typecheck = 120_000

describe('toDrizzle', () => {
  it('writes one state column for a single-root machine, with every leaf path', () => {
    const source = toDrizzle(Order)
    expect(source).toContain("import { pgEnum, pgTable, serial } from 'drizzle-orm/pg-core'")
    expect(source).toContain(
      "export const orderState = pgEnum('order_state', ['pending', 'on-hold', 'paid.packing', 'paid.shipped', 'done'])",
    )
    expect(source).toContain("export const orders = pgTable('orders', {")
    expect(source).toContain("state: orderState('state').notNull().default('pending'),")
  })

  it('writes one column for each region', () => {
    const source = toDrizzle(Editor)
    expect(source).toContain("export const editorBold = pgEnum('editor_bold', ['off', 'on'])")
    expect(source).toContain(
      "export const editorTextAlign = pgEnum('editor_text_align', ['left', 'center'])",
    )
    expect(source).toContain("bold: editorBold('bold').notNull().default('off'),")
    expect(source).toContain("textAlign: editorTextAlign('text_align').notNull().default('left'),")
  })

  it('uses the path of the first leaf as the default', () => {
    const nested = { states: { a: { initial: 'c', states: { b: {}, c: { states: { d: {} } } } } } }
    expect(toDrizzle(nested)).toContain(".default('a.c.d'),")
  })

  it('uses the table name from the options', () => {
    expect(toDrizzle(Order, { table: 'purchase' })).toContain(
      "export const purchase = pgTable('purchase', {",
    )
  })

  it('writes a text column with an enum for sqlite', () => {
    const source = toDrizzle(Editor, { dialect: 'sqlite' })
    expect(source).toContain("from 'drizzle-orm/sqlite-core'")
    expect(source).toContain("export const editorBold = ['off', 'on'] as const")
    expect(source).toContain("bold: text('bold', { enum: editorBold }).notNull().default('off'),")
  })

  it('writes a mysqlEnum column for mysql', () => {
    const source = toDrizzle(Editor, { dialect: 'mysql' })
    expect(source).toContain("from 'drizzle-orm/mysql-core'")
    expect(source).toContain("bold: mysqlEnum('bold', editorBold).notNull().default('off'),")
  })

  it.each(['pg', 'sqlite', 'mysql'] as const)(
    'writes source that type-checks against drizzle-orm (%s)',
    dialect => {
      for (const machine of [Order, Editor])
        expect(
          typeErrors(
            toDrizzle(machine, { dialect }) +
              // The insert type must accept a leaf path.
              (machine === Order
                ? "\nexport const ok: typeof orders.$inferInsert = { state: 'paid.shipped' }\n"
                : ''),
          ),
        ).toEqual([])
    },
    typecheck,
  )

  it(
    'types the column as the enum, so a string that is not a leaf path is an error',
    () => {
      const bad = "\nexport const bad: typeof orders.$inferInsert = { state: 'paid' }\n"
      expect(typeErrors(toDrizzle(Order) + bad)).toHaveLength(1)
    },
    typecheck,
  )
})

describe('toPrisma', () => {
  it('writes an enum for each state column and a model', () => {
    expect(toPrisma(Editor)).toBe(
      [
        'enum EditorBold {',
        '  off',
        '  on',
        '}',
        '',
        'enum EditorTextAlign {',
        '  left',
        '  center',
        '}',
        '',
        'model Editor {',
        '  id Int @id @default(autoincrement())',
        '  bold EditorBold @default(off)',
        '  textAlign EditorTextAlign @default(left) @map("text_align")',
        '}',
        '',
      ].join('\n'),
    )
  })

  it('maps each value that is not an identifier', () => {
    const source = toPrisma(Order, { model: 'Purchase' })
    expect(source).toContain('enum PurchaseState {')
    expect(source).toContain('\n  pending\n')
    expect(source).toContain('\n  on_hold @map("on-hold")\n')
    expect(source).toContain('\n  paid_shipped @map("paid.shipped")\n')
    expect(source).toContain('model Purchase {')
    expect(source).toContain('state PurchaseState @default(pending)')
  })

  it('refuses two values that map to one identifier', () => {
    expect(() => toPrisma({ states: { 'a-b': {}, a_b: {} } })).toThrow(/"a-b" and "a_b"/)
  })
})

describe('toRowCodec', () => {
  it('writes source without imports that type-checks, also against the real Machine', () => {
    for (const [machine, row] of [
      [Order, "{ state: 'paid.packing' }"],
      [Editor, "{ bold: 'on', textAlign: 'left' }"],
    ] as const) {
      const source = toRowCodec(machine)
      expect(source).not.toMatch(/^import /m)
      expect(
        typeErrors(
          `${source}
declare const real: import('@switchyard-ts/core').Machine<unknown>
export const row: ${machine.name}Row = toRow(fromRow(real, ${row}))
`,
        ),
      ).toEqual([])
    }
  }, 120_000)

  it('saves and restores a single-root machine with nested states', () => {
    const { toRow, fromRow } = evaluate(toRowCodec(Order))
    const order = new Order()
    expect(toRow(order)).toEqual({ state: 'pending' })
    order.pay()
    expect(toRow(order)).toEqual({ state: 'paid.packing' })

    const restored = fromRow(new Order(), toRow(order))
    expect(restored).toBeInstanceOf(Order)
    expect(restored.snapshot().configuration).toEqual(order.snapshot().configuration)
    restored.ship()
    expect(toRow(restored)).toEqual({ state: 'paid.shipped' })
  })

  it('restores a machine in a final state as done', () => {
    const { toRow, fromRow } = evaluate(toRowCodec(Order))
    const order = new Order()
    order.pay()
    order.close()
    expect(order.status).toBe('done')
    expect(fromRow(new Order(), toRow(order)).status).toBe('done')
  })

  it('saves and restores a machine with parallel regions', () => {
    const { toRow, fromRow } = evaluate(toRowCodec(Editor))
    const editor = new Editor()
    editor.embolden()
    expect(toRow(editor)).toEqual({ bold: 'on', textAlign: 'left' })

    const restored = fromRow(new Editor(), toRow(editor))
    expect(restored.snapshot().configuration).toEqual(editor.snapshot().configuration)
    restored.center()
    expect(toRow(restored)).toEqual({ bold: 'on', textAlign: 'center' })
  })

  it('uses the Prisma identifiers as row values when asked', () => {
    const source = toRowCodec(Order, { values: 'prisma' })
    expect(source).toContain("state: 'pending' | 'on_hold' | 'paid_packing'")
    const { toRow, fromRow } = evaluate(source)
    const order = new Order()
    order.pay()
    expect(toRow(order)).toEqual({ state: 'paid_packing' })
    expect(fromRow(new Order(), { state: 'on_hold' }).snapshot().configuration).toEqual(['on-hold'])
  })

  it('refuses a row value that is not a state', () => {
    const { fromRow } = evaluate(toRowCodec(Order))
    expect(() => fromRow(new Order(), { state: 'paid' })).toThrow(
      'Column "state" has the unknown state "paid"',
    )
    expect(() => fromRow(new Order(), { state: 'constructor' })).toThrow(/unknown state/)
  })
})

describe('what one column cannot store', () => {
  const withHistory: MachineConfig = {
    states: { a: { states: { h: { type: 'history' }, x: {}, y: {} } }, b: {} },
  }
  const nestedParallel: MachineConfig = {
    states: { a: { type: 'parallel', states: { r1: { states: { x: {} } }, r2: {} } } },
  }

  it.each([toDrizzle, toPrisma, toRowCodec])('%o refuses a history state', generate => {
    expect(() => generate(withHistory)).toThrow(/"a\.h".*history/)
  })

  it.each([toDrizzle, toPrisma, toRowCodec])('%o refuses a nested parallel state', generate => {
    expect(() => generate(nestedParallel)).toThrow(/"a".*parallel/)
  })
})

describe('the name option', () => {
  it('names the table, the enums, the model and the row type', () => {
    const drizzle = toDrizzle(Order, { name: 'Purchase' })
    expect(drizzle).toContain("export const purchases = pgTable('purchases', {")
    expect(drizzle).toContain("export const purchaseState = pgEnum('purchase_state',")
    expect(toPrisma(Order, { name: 'Purchase' })).toContain('model Purchase {')
    expect(toRowCodec(Order, { name: 'Purchase' })).toContain('export type PurchaseRow = {')
  })

  it('gives a table with a snake_case name a camelCase constant', () => {
    expect(toDrizzle(Editor, { table: 'rich_editors' })).toContain(
      "export const richEditors = pgTable('rich_editors', {",
    )
  })
})

describe('a name that is not an identifier', () => {
  it.each(['Order */ x', 'order row', '9Lives', ''])('%j throws', name => {
    expect(() => toDrizzle(Order, { name })).toThrow('must be an identifier')
    expect(() => toPrisma(Order, { name })).toThrow('must be an identifier')
    expect(() => toRowCodec(Order, { name })).toThrow('must be an identifier')
    expect(() => toPrisma(Order, { model: name || ' ' })).toThrow('must be an identifier')
  })
})

describe('region names', () => {
  const regions = (...keys: string[]): MachineConfig => ({
    type: 'parallel',
    states: Object.fromEntries(
      keys.map(k => [k, { initial: 'off', states: { off: {}, on: { type: 'final' } } }]),
    ),
  })

  it('refuses a region named id, which is the name of the primary key', () => {
    for (const make of [toDrizzle, toPrisma, toRowCodec])
      expect(() => make(regions('id', 'other'))).toThrow('"id" is the primary key')
  })

  it('gives a Prisma row the field names of the Prisma model', () => {
    const config = regions('payment_status')
    expect(toPrisma(config)).toContain('paymentStatus MachinePaymentStatus')
    const prisma = toRowCodec(config, { values: 'prisma' })
    expect(prisma).toContain("  paymentStatus: 'off' | 'on'")
    expect(prisma).not.toContain('payment_status:')
    const { toRow, fromRow } = evaluate(prisma)
    // The codec uses only snapshot() and restore().
    let snapshot = { configuration: [] as string[] }
    const stored = {
      restore: (to: typeof snapshot) => void (snapshot = to),
      snapshot: () => snapshot,
    } as unknown as Machine<unknown>
    const machine = fromRow(stored, { paymentStatus: 'on' })
    expect(machine.snapshot().configuration).toEqual(['payment_status.on'])
    expect(toRow(machine)).toEqual({ paymentStatus: 'on' })
    // A Drizzle row has the keys of the table definition, which are the region names.
    expect(toRowCodec(config)).toContain("  payment_status: 'off' | 'on'")
  })
})
