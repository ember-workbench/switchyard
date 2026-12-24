import { createInterpreter, type Action, type Guard, type MachineConfig } from '@switchyard-ts/core'
import { describe, expect, it } from 'vitest'
import { fromScxml, fromXState, toClassSource, toScxml, toXState } from '../src/index.js'
import type { XStateNode } from '../src/index.js'

const fn = <F extends (...args: never[]) => unknown>(name: string, f: F): F =>
  Object.defineProperty(f, 'name', { value: name })
const act = (name: string): Action => fn(name, () => {})
const grd = (name: string): Guard => fn(name, (() => true) as Guard)

const rich: MachineConfig = {
  initial: 'a',
  entry: [],
  states: {
    a: {
      entry: [act('enterA')],
      exit: [act('exitA')],
      on: {
        go: [
          { target: 'b.b1', guard: grd('ok'), actions: [act('x')], reenter: true },
          { target: 'b' },
        ],
      },
      always: [{ target: 'b', guard: grd('ready') }],
      after: { 100: { target: 'b' } },
      invoke: [{ src: async () => {}, onDone: { target: 'b' }, onError: { target: 'b' } }],
    },
    b: {
      initial: 'b1',
      states: {
        b1: {},
        b2: { type: 'final' },
        h: { type: 'history', history: 'deep', target: 'b1' },
      },
    },
    p: { type: 'parallel', states: { r1: { states: { s: {} } }, r2: { states: { t: {} } } } },
  },
}

describe('toXState characterization', () => {
  it('writes entry, exit, after, invoke, always and history', () => {
    expect(toXState(rich, 'rich')).toMatchInlineSnapshot(`
      {
        "id": "rich",
        "initial": "a",
        "states": {
          "a": {
            "after": {
              "100": [
                {
                  "target": "#rich.b",
                },
              ],
            },
            "always": [
              {
                "guard": "ready",
                "target": "#rich.b",
              },
            ],
            "entry": [
              "enterA",
            ],
            "exit": [
              "exitA",
            ],
            "invoke": [
              {
                "id": "a:invocation[0]",
                "onDone": {
                  "target": "#rich.b",
                },
                "onError": {
                  "target": "#rich.b",
                },
                "src": "a:invocation[0]",
              },
            ],
            "on": {
              "go": [
                {
                  "actions": [
                    "x",
                  ],
                  "guard": "ok",
                  "reenter": true,
                  "target": "#rich.b.b1",
                },
                {
                  "target": "#rich.b",
                },
              ],
            },
          },
          "b": {
            "initial": "b1",
            "states": {
              "b1": {},
              "b2": {
                "type": "final",
              },
              "h": {
                "history": "deep",
                "target": "#rich.b1",
                "type": "history",
              },
            },
          },
          "p": {
            "states": {
              "r1": {
                "initial": "s",
                "states": {
                  "s": {},
                },
              },
              "r2": {
                "initial": "t",
                "states": {
                  "t": {},
                },
              },
            },
            "type": "parallel",
          },
        },
      }
    `)
  })
})

const xs: XStateNode = {
  id: 'x',
  initial: 'a',
  entry: ['top'],
  states: {
    a: {
      entry: ['e1', { type: 'e2' }],
      exit: 'x1',
      on: {
        go: [
          {
            target: ['b', 'c'],
            guard: { type: 'g' },
            actions: ['act', { type: 'act2' }],
            reenter: true,
          },
          'b',
        ],
      },
      always: { target: 'b' },
      after: { 50: 'b', slow: { target: '#x.b' } },
      invoke: [{ src: 'load', id: 'ld', onDone: 'b', onError: { target: 'c' } }, { src: 'plain' }],
    },
    b: { type: 'history', history: 'deep', target: 'a' },
    c: { type: 'atomic' },
  },
}
const impl = {
  guards: { g: () => true },
  actions: { act: () => {} },
  actors: { load: async () => {}, plain: async () => {} },
}

describe('fromXState characterization', () => {
  it('reads entry, exit, after, invoke, always and history', () => {
    const c = fromXState(xs, impl)
    const show = (v: unknown): unknown =>
      JSON.parse(
        JSON.stringify(v, (_k, x: unknown) =>
          typeof x === 'function' ? `fn:${(x as { name: string }).name}` : x,
        ),
      )
    expect(show(c)).toMatchInlineSnapshot(`
      {
        "entry": [
          "fn:top",
        ],
        "initial": "a",
        "states": {
          "a": {
            "after": {
              "50": [
                {
                  "target": "b",
                },
              ],
              "slow": [
                {
                  "target": "b",
                },
              ],
            },
            "always": [
              {
                "target": "b",
              },
            ],
            "entry": [
              "fn:e1",
              "fn:e2",
            ],
            "exit": [
              "fn:x1",
            ],
            "invoke": [
              {
                "id": "ld",
                "onDone": {
                  "target": "b",
                },
                "onError": {
                  "target": "c",
                },
                "src": "fn:load",
              },
              {
                "src": "fn:plain",
              },
            ],
            "on": {
              "go": [
                {
                  "actions": [
                    "fn:act",
                    "fn:act2",
                  ],
                  "guard": "fn:g",
                  "reenter": true,
                  "target": [
                    "b",
                    "c",
                  ],
                },
                {
                  "target": "b",
                },
              ],
            },
          },
          "b": {
            "history": "deep",
            "target": "a",
            "type": "history",
          },
          "c": {},
        },
      }
    `)
  })
})

describe('toClassSource characterization', () => {
  it('converts a rich config', () => {
    const cfg: XStateNode = {
      id: 'rich',
      initial: 'idle',
      entry: 'rootEntry',
      states: {
        idle: {
          entry: ['start', { type: 'wake up' }],
          exit: ['stop'],
          on: {
            go: [
              { target: ['busy', 'nested'] },
              { target: 'busy', guard: 'ok', reenter: true, actions: ['log', { type: 'log2' }] },
            ],
            'media.ended': { target: 'busy', guard: { type: 'two words' } },
            toString: 'busy',
          },
          always: [{ target: 'busy' }, 'idle'],
          after: { 500: 'busy', delayGetter: { target: 'busy' } },
          invoke: [
            { id: 'fetchId', src: 'fetch', onDone: 'busy', onError: { target: 'idle' } },
            { src: 'same', id: 'same' },
          ],
        },
        busy: {
          type: 'parallel',
          states: {},
        },
        nested: {
          initial: 'x',
          states: { x: { type: 'final' }, y: {}, hist: { type: 'history', history: 'deep' } },
          on: { back: '.x' },
        },
      },
    }
    ;(cfg as { onDone?: string }).onDone = 'idle'
    expect(toClassSource(cfg)).toMatchInlineSnapshot(`
      "// Generated by @switchyard-ts/interop from an xstate config.
      import { Machine, State, after, always, invoke, onEntry, onExit, transition } from '@switchyard-ts/core'

      export class RichNested extends State {
        private declare readonly brand: never
        static X = RichNested.of('x', { final: true })
        static Y = RichNested.of('y')
      }

      export class RichState extends State<RichNested> {
        private declare readonly brand: never
        static Idle = RichState.of('idle')
        static Busy = RichState.of('busy')
        static Nested = RichState.of('nested', { children: RichNested, history: 'deep' })
      }

      // Not converted: state "busy" is parallel; only the root can be; root entry, exit and invoke; onDone of "(root)"; "go" on "idle" has several targets.

      export class Rich extends Machine<RichState> {
        get ok(): boolean {
          return false // TODO: the "ok" guard
        }

        // TODO: guard "two words" is not a getter name

        get delayGetter(): number {
          return 0 // TODO: the "delayGetter" delay
        }

        @transition({ from: RichState.Idle, to: RichState.Busy, guard: 'ok', reenter: true })
        go() {
          // xstate actions: log, log2
        }

        @transition({ event: 'media.ended', from: RichState.Idle, to: RichState.Busy, guard: 'two words' })
        onMediaEnded() {}

        @transition({ from: RichState.Idle, to: RichState.Busy })
        toString() {}

        @transition({ from: RichState.Nested, to: RichNested.X })
        back() {}

        @always({ from: RichState.Idle, to: RichState.Busy })
        alwaysIdle() {}

        @always({ from: RichState.Idle, to: RichState.Idle })
        alwaysIdle1() {}

        @after(500, { from: RichState.Idle, to: RichState.Busy })
        after_500Idle() {}

        @after('delayGetter', { from: RichState.Idle, to: RichState.Busy })
        afterDelayGetterIdle() {}

        @onEntry(RichState.Idle)
        startAction() {}

        @onEntry(RichState.Idle)
        WakeUp() {}

        @onExit(RichState.Idle)
        stopAction() {}

        @invoke(RichState.Idle, { id: 'fetchId', onDone: RichState.Busy, onError: RichState.Idle })
        async fetch(_signal: AbortSignal) {
          // TODO: the "fetch" actor
        }

        @invoke(RichState.Idle)
        async same(_signal: AbortSignal) {
          // TODO: the "same" actor
        }
      }
      "
    `)
  })

  it('converts a parallel root', () => {
    const cfg: XStateNode = {
      id: 'par',
      type: 'parallel',
      states: {
        left: { initial: 'l1', states: { l1: { on: { go: 'l2' } }, l2: { entry: 'e' } } },
        right: {
          initial: 'r1',
          states: { r1: { on: { go: { target: '#par.left.l2' } } }, r2: {} },
        },
      },
    }
    expect(toClassSource(cfg)).toMatchInlineSnapshot(`
      "// Generated by @switchyard-ts/interop from an xstate config.
      import { Machine, State, onEntry, region, transition } from '@switchyard-ts/core'

      export class ParLeft extends State {
        private declare readonly brand: never
        static L1 = ParLeft.of('l1')
        static L2 = ParLeft.of('l2')
      }

      export class ParRight extends State {
        private declare readonly brand: never
        static R1 = ParRight.of('r1')
        static R2 = ParRight.of('r2')
      }

      export class Par extends Machine<{ left: ParLeft; right: ParRight }> {
        @region(ParLeft) accessor left!: ParLeft

        @region(ParRight) accessor right!: ParRight

        @transition({ in: 'left', from: ParLeft.L1, to: ParLeft.L2 })
        @transition({ in: 'left', from: ParRight.R1, to: ParLeft.L2 })
        go() {}

        @onEntry(ParLeft.L2, { in: 'left' })
        e() {}
      }
      "
    `)
    expect(() => toClassSource({ type: 'parallel', states: { 'bad name': {} } })).toThrow(
      /Region "bad name" is not an identifier/,
    )
    expect(() =>
      toClassSource({ initial: 'a', states: { a: { on: { go: { target: 'zz' } } } } }),
    ).toThrow(/names no state/)
  })
})

const scxmlDoc = `<?xml version="1.0"?>
<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="top">
  <state id="top" initial="top.one">
    <onentry><send event="ping"/><log expr="e"/><log/></onentry>
    <onexit><raise event="bye"/></onexit>
    <state id="top.one"><transition target="top.two" type="internal"/></state>
    <state id="top.two"/>
    <history id="top.h" type="deep"><transition target="top.one"/></history>
    <transition event="x y.*" target="par"/>
  </state>
  <parallel id="par"><state><state id="inner"/></state><final/></parallel>
</scxml>`

describe('fromScxml characterization', () => {
  it('reads structure and executable content', () => {
    const show = (v: unknown): unknown =>
      JSON.parse(
        JSON.stringify(v, (_k, x: unknown) =>
          typeof x === 'function' ? `fn:${(x as { name: string }).name}` : x,
        ),
      )
    expect(show(fromScxml(scxmlDoc))).toMatchInlineSnapshot(`
      {
        "initial": "top",
        "states": {
          "par": {
            "states": {
              "_anonymous1": {
                "states": {
                  "inner": {},
                },
              },
              "_anonymous2": {
                "type": "final",
              },
            },
            "type": "parallel",
          },
          "top": {
            "entry": [
              "fn:send ping",
              "fn:e",
              "fn:log",
            ],
            "exit": [
              "fn:raise bye",
            ],
            "initial": "one",
            "on": {
              "x x.* y.*": [
                {
                  "reenter": true,
                  "target": "par",
                },
              ],
            },
            "states": {
              "h": {
                "history": "deep",
                "target": "top.one",
                "type": "history",
              },
              "one": {
                "always": [
                  {
                    "target": "top.two",
                  },
                ],
              },
              "two": {},
            },
          },
        },
      }
    `)
  })

  it('runs a loaded document', () => {
    const i = createInterpreter(fromScxml(scxmlDoc)).start()
    expect(i.configuration).toMatchInlineSnapshot(`
      [
        "top",
        "top.two",
      ]
    `)
  })

  it('refuses bad documents', () => {
    const wrap = (inner: string) => `<scxml initial="a">${inner}</scxml>`
    const bad = (inner: string) => () => fromScxml(wrap(inner))
    expect(() => fromScxml('<foo/>')).toThrow(/no <scxml> element/)
    expect(bad('<state id="a.b.c"/>')).toThrow(/contains "\."/)
    expect(bad('<state id="a"><transition target="zz"/></state>')).toThrow(/names no state/)
    expect(
      bad(
        '<state id="a"><history id="h"><transition target="a"/><transition target="a"/></history></state>',
      ),
    ).not.toThrow()
    expect(bad('<state id="a" initial="a a"><state id="b"/></state>')).toThrow(/one direct child/)
    expect(bad('<state id="a" initial="q"><state id="b"/></state>')).toThrow(/one direct child/)
    expect(
      bad(
        '<state id="a"><initial><transition target="b"><raise event="e"/></transition></initial><state id="b"/></state>',
      ),
    ).toThrow(/Executable content/)
    expect(bad('<state id="a"><foo/></state>')).toThrow(/<foo> is not supported/)
    expect(bad('<state id="a"><onentry><send event="e" delay="1s"/></onentry></state>')).toThrow(
      /<send> is not supported/,
    )
    expect(
      bad(
        '<state id="a"><history id="h"><transition target="a b"/></history><state id="b"/></state>',
      ),
    ).toThrow(/several targets/)
  })

  it('reads the exact marker and a history default', () => {
    const xml = `<scxml xmlns:q="https://ember-workbench.dev/switchyard" q:descriptors="exact" initial="a"><state id="a"><transition event="foo" target="a" type="internal"/></state></scxml>`
    expect(fromScxml(xml).states!['a']!.on).toMatchInlineSnapshot(`
      {
        "foo": [
          {
            "target": "a",
          },
        ],
      }
    `)
  })
})

describe('toScxml characterization', () => {
  it('writes a rich machine', () => {
    const plain: MachineConfig = {
      initial: 'a',
      states: {
        a: {
          entry: [act('enterA')],
          exit: [act('exitA')],
          on: {
            go: [
              { target: 'b.b1', guard: grd('ok'), actions: [act('x')], reenter: true },
              { target: ['b', 'p'] },
            ],
          },
          always: [{ target: 'b', guard: grd('ready') }],
        },
        b: {
          states: {
            b1: {},
            b2: { type: 'final' },
            h: { type: 'history', history: 'deep', target: 'b1' },
            h2: { type: 'history' },
          },
        },
        p: { type: 'parallel', states: { r1: { states: { s: {} } }, r2: { states: { t: {} } } } },
      },
    }
    expect(toScxml(plain, 'n')).toMatchInlineSnapshot(`
      "<?xml version="1.0" encoding="UTF-8"?>
      <scxml xmlns="http://www.w3.org/2005/07/scxml" xmlns:sy="https://ember-workbench.dev/switchyard" sy:descriptors="exact" version="1.0" name="n" initial="a">
        <state id="a">
          <onentry>
            <log label="enterA"/>
          </onentry>
          <onexit>
            <log label="exitA"/>
          </onexit>
          <transition event="go" cond="ok" target="b.b1">
            <log label="x"/>
          </transition>
          <transition event="go" target="b p" type="internal"/>
          <transition cond="ready" target="b" type="internal"/>
        </state>
        <state id="b" initial="b.b1">
          <state id="b.b1"/>
          <final id="b.b2"/>
          <history id="b.h" type="deep">
            <transition target="b1"/>
          </history>
          <history id="b.h2" type="shallow">
            <transition target="b.b1"/>
          </history>
        </state>
        <parallel id="p">
          <state id="p.r1" initial="p.r1.s">
            <state id="p.r1.s"/>
          </state>
          <state id="p.r2" initial="p.r2.t">
            <state id="p.r2.t"/>
          </state>
        </parallel>
      </scxml>
      "
    `)
    expect(
      toScxml({
        states: { a: { on: { go: { target: 'a' } } } },
        on: { top: { target: 'a' } },
        always: [{ target: 'a' }],
      }),
    ).toMatchInlineSnapshot(`
      "<?xml version="1.0" encoding="UTF-8"?>
      <scxml xmlns="http://www.w3.org/2005/07/scxml" xmlns:sy="https://ember-workbench.dev/switchyard" sy:descriptors="exact" version="1.0" initial="a">
        <transition event="top" target="a" type="internal"/>
        <transition target="a" type="internal"/>
        <state id="a">
          <transition event="go" target="a" type="internal"/>
        </state>
      </scxml>
      "
    `)
  })

  it('refuses what it cannot write', () => {
    const un = fn('', (() => true) as Guard)
    expect(() => toScxml({ type: 'parallel', states: {} })).toThrow(/parallel root/)
    expect(() => toScxml({ entry: [act('e')], states: {} })).toThrow(/Root entry/)
    expect(() => toScxml({ states: { a: { on: { go: { target: 'a', guard: un } } } } })).toThrow(
      /unnamed guard/,
    )
    expect(() => toScxml({ states: { a: { after: { 1: { target: 'a' } } } } })).toThrow(
      /"a": after/,
    )
  })
})
