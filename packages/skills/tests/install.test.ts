import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { install } from '../src/index.js'

const assets = fileURLToPath(new URL('../assets', import.meta.url))
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  )

describe('install', () => {
  it('writes the skills and the rule into .claude, and reports what it wrote', () => {
    const repo = mkdtempSync(join(tmpdir(), 'switchyard-skills-'))
    const written = install(repo).map(f => relative(repo, f))
    expect(written.sort()).toEqual([
      '.claude/rules/switchyard-state-machines.md',
      '.claude/skills/switchyard-design/SKILL.md',
      '.claude/skills/switchyard-design/reference/bindings.md',
      '.claude/skills/switchyard-design/reference/interview.md',
      '.claude/skills/switchyard/SKILL.md',
    ])
    const read = (f: string) => readFileSync(join(repo, f), 'utf8')
    expect(read('.claude/skills/switchyard/SKILL.md')).toMatch(
      /^---\nname: switchyard\ndescription: /,
    )
    expect(read('.claude/skills/switchyard-design/SKILL.md')).toMatch(
      /^---\nname: switchyard-design\ndescription: /,
    )
    expect(read('.claude/rules/switchyard-state-machines.md')).toContain(
      '## State machines: make them explicit',
    )
  })

  it('--dry-run writes nothing', () => {
    const repo = mkdtempSync(join(tmpdir(), 'switchyard-skills-'))
    expect(install(repo, { dryRun: true })).toHaveLength(5)
    expect(existsSync(join(repo, '.claude'))).toBe(false)
  })
})

describe('the shipped text', () => {
  it('names no product that it came from, and no command that this package does not have', () => {
    for (const file of files(assets)) {
      const text = readFileSync(file, 'utf8')
      expect(text, file).not.toMatch(
        /casefleet|casey|\bPRDs?\b|\bADRs?\b|citation|redact|machine\.py|python/i,
      )
    }
  })

  it('names only design commands that the CLI has', () => {
    const text = files(join(assets, 'skills/switchyard-design'))
      .map(f => readFileSync(f, 'utf8'))
      .join('\n')
    const commands = [...text.matchAll(/switchyard design (\w+)/g)].map(m => m[1])
    expect(commands.length).toBeGreaterThan(3)
    expect(new Set(commands)).toEqual(new Set(['new', 'check', 'build', 'gherkin']))
  })
})
