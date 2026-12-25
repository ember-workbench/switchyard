import { describe, expect, it } from 'vitest'
import { safeSvg } from '../src/design/livery.js'

describe('safeSvg', () => {
  it('keeps a drawing as it is', () => {
    const svg =
      '<svg viewBox="0 0 8 8"><a href="https://example.test/?a=1"><path d="M0 0h8" class="on"/></a><use href="#mark"/></svg>'
    expect(safeSvg(`<?xml version="1.0"?>\n<!DOCTYPE svg>${svg}\n`)).toBe(svg)
  })

  it.each([
    ['a script', '<svg><script>x()</script><g/></svg>', '<svg><g/></svg>'],
    [
      'a script in a script',
      '<svg><scr<script></script>ipt>x()</script><g/></svg>',
      '<svg><g/></svg>',
    ],
    ['an event attribute', '<svg onload="x()"><g/></svg>', '<svg><g/></svg>'],
    ['an event attribute after a slash', '<svg/onload=x()><g/></svg>', '<svg><g/></svg>'],
    [
      'an event attribute after a quote',
      '<svg id="a"onload="x()"><g/></svg>',
      '<svg id="a"><g/></svg>',
    ],
    ['a script link', '<a href="javascript:x()"><g/></a>', '<a ><g/></a>'],
    ['a script link with a space', "<a xlink:href=' JavaScript:x()'><g/></a>", '<a ><g/></a>'],
    ['a script link with no quotes', '<a href=javascript:x()><g/></a>', '<a ><g/></a>'],
    [
      'a script link in entities',
      '<a href="&#106;ava&#x73;cript&colon;x()"><g/></a>',
      '<a ><g/></a>',
    ],
    ['a script link with a tab', '<a href="java&Tab;script:x()"><g/></a>', '<a ><g/></a>'],
    [
      'a script with an end tag that has attributes',
      '<svg><script>x()</script x="1"><g/></svg>',
      '<svg><g/></svg>',
    ],
    ['a script with no end tag', '<svg><g/><script>x()</svg>', '<svg><g/>x()</svg>'],
  ])('removes %s', (_name, svg, clean) => {
    expect(safeSvg(svg)).toBe(clean)
  })

  it('takes linear time on a long run of spaces', () => {
    const svg = `<svg>${' '.repeat(50_000)}x</svg>`
    const start = performance.now()
    expect(safeSvg(svg)).toBe(svg)
    expect(performance.now() - start).toBeLessThan(200)
  })
})
