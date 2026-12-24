// ESLint rules for Switchyard. They read one file's syntax: State enums (`class X extends
// State` with `static Y = X.of('y')`) and machines (`class M extends Machine`) declared in it.
import { isObject, isString } from '@sindresorhus/is'
import type { Rule } from 'eslint'

interface N {
  type: string
  [key: string]: unknown
}

const node = (v: unknown) => v as N
const isNode = (v: unknown): v is N => isObject(v) && isString((v as N).type)

/** The child nodes of a node, in key order. The `parent` key is skipped. */
function childNodes(root: N): N[] {
  return Object.entries(root)
    .filter(([key]) => key !== 'parent')
    .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
    .filter(isNode)
}

function walk(root: N, visit: (n: N, ancestors: N[]) => void, ancestors: N[] = []) {
  visit(root, ancestors)
  for (const child of childNodes(root)) walk(child, visit, [...ancestors, root])
}

const name = (n: unknown): string | undefined => {
  const x = node(n)
  return x?.type === 'Identifier' ? (x['name'] as string) : undefined
}
const superName = (cls: N) => name(cls['superClass'])
/** The name of a class in a message. `export default class extends State` has none. */
const classLabel = (cls: N, fallback: string) => name(cls['id']) ?? fallback

/** `E.M` → ['E', 'M'] */
function memberRef(n: unknown): [string, string] | undefined {
  const x = node(n)
  if (x?.type !== 'MemberExpression' || x['computed']) return undefined
  const object = name(x['object'])
  const property = name(x['property'])
  return object && property ? [object, property] : undefined
}

/** True for `static Y = cls.of('y')`. */
function isStateMember(m: N, cls: string): boolean {
  if (m.type !== 'PropertyDefinition' || !m['static']) return false
  const value = node(m['value'])
  const callee = value?.type === 'CallExpression' ? memberRef(value['callee']) : undefined
  return callee !== undefined && callee[0] === cls && callee[1] === 'of'
}

const classMembers = (cls: N) => node(cls['body'])['body'] as N[]

/** Every `class E extends State` in the file, with its members in declaration order. */
function stateEnums(program: N): Map<string, string[]> {
  const enums = new Map<string, string[]>()
  walk(program, n => {
    if (n.type !== 'ClassDeclaration' || superName(n) !== 'State') return
    const cls = name(n['id'])!
    enums.set(
      cls,
      classMembers(n)
        .filter(m => isStateMember(m, cls))
        .map(m => name(m['key'])!),
    )
  })
  return enums
}

/** The `E.M` that a transition option (`to`, `onDone`, `onError`) targets, as `E.M`. */
function transitionTarget(n: N): string | undefined {
  if (n.type !== 'Property' || !['to', 'onDone', 'onError'].includes(name(n['key']) ?? ''))
    return undefined
  let value = node(n['value'])
  if (value.type === 'CallExpression' && name(value['callee']) === 'history')
    value = node((value['arguments'] as N[])[0])
  return memberRef(value)?.join('.')
}

/** The enums that a machine uses, and the `E.M` names that a transition targets. */
function stateUsage(root: N, enums: Map<string, string[]>) {
  const used = new Set<string>()
  const targeted = new Set<string>()
  walk(root, (n, ancestors) => {
    const ref = memberRef(n)
    if (
      ref &&
      enums.has(ref[0]) &&
      ancestors.some(a => a.type === 'ClassDeclaration' && superName(a) === 'Machine')
    )
      used.add(ref[0])
    const target = transitionTarget(n)
    if (target) targeted.add(target)
  })
  return { used, targeted }
}

const noUnreachableState: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Report State members that no machine in the file can ever enter' },
    schema: [],
  },
  create(context) {
    return {
      'Program:exit'(program) {
        const root = node(program)
        const enums = stateEnums(root)
        const { used, targeted } = stateUsage(root, enums)
        walk(root, n => {
          if (n.type !== 'ClassDeclaration' || superName(n) !== 'State') return
          const cls = name(n['id'])!
          if (!used.has(cls)) return
          const [, ...rest] = enums.get(cls)!
          for (const m of classMembers(n)) {
            const member = name(m['key'])
            if (member && rest.includes(member) && !targeted.has(`${cls}.${member}`))
              context.report({
                node: m as never,
                message: `${cls}.${member} is never entered: it is not the first state, and nothing targets it.`,
              })
          }
        })
      },
    }
  },
}

/** Reports each name in a guard, or in a combination of guards, that `members` does not have. */
function checkGuard(value: N, members: Set<unknown>, report: (literal: N) => void) {
  if (value.type === 'Literal' && isString(value['value'])) {
    if (!members.has(value['value'])) report(value)
    return
  }
  if (value.type !== 'CallExpression') return
  if (!['and', 'or', 'not'].includes(name(value['callee']) ?? '')) return
  for (const arg of value['arguments'] as N[]) checkGuard(arg, members, report)
}

const noUnknownGuard: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Report guard names that are not members of the machine class' },
    schema: [],
  },
  create(context) {
    return {
      ClassDeclaration(cls) {
        const c = node(cls)
        // A subclass of another machine may inherit its getters; only direct Machines are checked.
        if (superName(c) !== 'Machine') return
        const members = new Set(classMembers(c).map(m => name(m['key'])))
        const report = (literal: N) =>
          context.report({
            node: literal as never,
            message: `Guard "${literal['value'] as string}" is not a getter, field or method of ${classLabel(c, 'this class')}.`,
          })
        walk(c, (n, ancestors) => {
          if (n.type !== 'Property' || name(n['key']) !== 'guard') return
          // A `guard` in the body of a method belongs to some other object.
          if (ancestors.some(a => a.type === 'Decorator'))
            checkGuard(node(n['value']), members, report)
        })
      },
    }
  },
}

const exhaustiveStateSwitch: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Require a switch on `.state` to handle every member, or have a default' },
    schema: [],
  },
  create(context) {
    let enums = new Map<string, string[]>()
    return {
      Program(program) {
        enums = stateEnums(node(program))
      },
      SwitchStatement(statement) {
        const s = node(statement)
        const discriminant = node(s['discriminant'])
        if (discriminant.type !== 'MemberExpression' || name(discriminant['property']) !== 'state')
          return
        const cases = s['cases'] as N[]
        if (cases.some(c => c['test'] === null)) return
        const refs = cases.map(c => memberRef(c['test'])).filter(r => r && enums.has(r[0])) as [
          string,
          string,
        ][]
        if (!refs.length) return
        const cls = refs[0]![0]
        const handled = new Set(refs.filter(r => r[0] === cls).map(r => r[1]))
        const missing = enums.get(cls)!.filter(m => !handled.has(m))
        if (missing.length)
          context.report({
            node: statement,
            message: `switch on ${context.sourceCode.getText(discriminant as never)} misses ${missing.map(m => `${cls}.${m}`).join(', ')}; add them or a default.`,
          })
      },
    }
  },
}

const EQUALITY = ['===', '!==', '==', '!=']
// Rewritten without parentheses only when the other side is already a plain reference.
const PLAIN = ['Identifier', 'MemberExpression', 'ThisExpression']

/** The predicate of a comparison, and the `!` that it needs. Empty when there is no predicate. */
function choosePredicate(
  has: Set<string>,
  member: string,
  negated: boolean,
): [string, string] | [] {
  const [is, isNot] = [`is${member}`, `isNot${member}`]
  const [first, second] = negated ? [isNot, is] : [is, isNot]
  if (has.has(first)) return [first, '']
  if (has.has(second)) return [second, '!']
  return []
}

/** The state reference of a comparison, and the other side. */
function comparedState(b: N, members: Map<string, Set<string>>) {
  const left = memberRef(b['left'])
  const onLeft = left !== undefined && members.has(left[0])
  const ref = onLeft ? left : memberRef(b['right'])
  const other = onLeft ? b['right'] : b['left']
  return ref && members.has(ref[0]) ? { ref, other } : undefined
}

/** What the message tells the user to write in the place of a comparison. */
function advice(pred: string | undefined, member: string, text: string, fixable: boolean) {
  if (!pred) return `add an \`@is()\` predicate \`is${member}\``
  return fixable ? `\`${text}\`` : `\`.${pred}\``
}

const preferStatePredicate: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Compare states with @is()/@isNot() predicates, not === against a member',
    },
    fixable: 'code',
    schema: [],
  },
  create(context) {
    let members = new Map<string, Set<string>>()
    return {
      Program(program) {
        members = new Map()
        walk(node(program), n => {
          if (n.type !== 'ClassDeclaration' || superName(n) !== 'State') return
          const keys = (node(n['body'])['body'] as N[]).map(m => name(m['key']))
          members.set(name(n['id'])!, new Set(keys.filter(isString)))
        })
      },
      BinaryExpression(expr) {
        const b = node(expr)
        const operator = b['operator'] as string
        if (!EQUALITY.includes(operator)) return
        const compared = comparedState(b, members)
        if (!compared) return
        const [cls, member] = compared.ref
        const [pred, bang] = choosePredicate(members.get(cls)!, member, operator.startsWith('!'))
        const source = context.sourceCode
        const text = `${bang}${source.getText(compared.other as never)}.${pred}`
        const fixable = pred !== undefined && PLAIN.includes(node(compared.other).type)
        const use = advice(pred, member, text, fixable)
        context.report({
          node: expr,
          message: `Compare states with their @is()/@isNot() predicate (${use}), not \`${source.getText(expr)}\`.`,
          ...(fixable ? { fix: fixer => fixer.replaceText(expr, text) } : {}),
        })
      },
    }
  },
}

interface Loc {
  start: { line: number; column: number }
}

const BRAND = 'private declare readonly brand: never'

const stateBrand: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Require each State enum to declare its brand, so its type is its own' },
    fixable: 'code',
    schema: [],
  },
  create(context) {
    return {
      ClassDeclaration(cls) {
        const c = node(cls)
        if (superName(c) !== 'State') return
        const body = node(c['body'])
        const members = classMembers(c)
        const branded = members.some(
          m => name(m['key']) === 'brand' && m['accessibility'] === 'private',
        )
        if (branded) return
        context.report({
          node: cls,
          message: `${classLabel(c, 'This class')} needs \`${BRAND}\`, so TypeScript tells its states from other enums.`,
          fix: fixer => {
            const [open] = body['range'] as [number, number]
            const first = members[0]?.['loc'] as Loc | undefined
            if (first?.start.line === (body['loc'] as Loc).start.line)
              return fixer.insertTextAfterRange([open, open + 1], ` ${BRAND};`)
            const indent = ' '.repeat(first?.start.column ?? 2)
            return fixer.insertTextAfterRange([open, open + 1], `\n${indent}${BRAND}`)
          },
        })
      },
    }
  },
}

const rules = {
  'no-unreachable-state': noUnreachableState,
  'no-unknown-guard': noUnknownGuard,
  'exhaustive-state-switch': exhaustiveStateSwitch,
  'state-brand': stateBrand,
  'prefer-state-predicate': preferStatePredicate,
}

/**
 * The plugin: the rules, and a `recommended` flat config that turns each one on.
 */
const plugin = {
  meta: { name: '@switchyard-ts/eslint-plugin' },
  rules,
  configs: {} as Record<string, unknown>,
}

/** Flat config: `export default [switchyard.configs.recommended]`. */
plugin.configs['recommended'] = {
  plugins: { switchyard: plugin },
  rules: {
    'switchyard/no-unreachable-state': 'error',
    'switchyard/no-unknown-guard': 'error',
    'switchyard/exhaustive-state-switch': 'warn',
    'switchyard/state-brand': 'error',
    'switchyard/prefer-state-predicate': 'error',
  },
}

export default plugin
