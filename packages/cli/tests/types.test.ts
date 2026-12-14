import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempProject, run, type TempProject } from './support/temp-project.js'

let project: TempProject

vi.mock('../src/utils/env.js', () => ({ loadEnvFile: vi.fn() }))
vi.mock('../src/utils/config.js', () => ({
  resolveConfig: vi.fn(async () => ({
    schema: {
      base_path: project.schemas,
      folders: {
        content_types: 'content-types',
        paragraph_types: 'paragraph-types',
        taxonomy_types: 'taxonomy-types',
        enum_types: 'enum-types',
      },
    },
    api: { prefix: '/api', media: undefined },
    programmatic: { dir: './src/programmatic' },
  })),
}))

import { runTypes } from '../src/commands/types.js'
import { parseProjectSchemas } from '../src/utils/registry.js'
import { generateManguitoEnv, MANGUITO_ENV_PATH } from '../src/codegen/manguito-env.js'

const title = { name: 'title', label: 'Title', type: 'text/plain', required: false }
const NO_TSCONFIG_SRC = 'does not include src/manguito-env.d.ts'

beforeEach(() => {
  project = makeTempProject()
  project.writeType('content--blog_post', [title])
})
afterEach(() => {
  project.cleanup()
})

function envFile(): string {
  return path.join(project.root, MANGUITO_ENV_PATH)
}
function writeTsconfig(text: string): void {
  fs.writeFileSync(path.join(project.root, 'tsconfig.json'), text)
}

describe('manguito types', () => {
  it('writes src/manguito-env.d.ts from the schemas', async () => {
    // MUTATION: write an empty or fixed string instead of generateManguitoEnv(registry).
    const result = await run(() => runTypes({}, { cwd: project.root }))

    const parsed = parseProjectSchemas(project.root, {
      schema: { base_path: project.schemas, folders: {
        content_types: 'content-types', paragraph_types: 'paragraph-types',
        taxonomy_types: 'taxonomy-types', enum_types: 'enum-types',
      } },
    } as never)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(result.exitCode).toBeNull()
    expect(fs.readFileSync(envFile(), 'utf8')).toBe(generateManguitoEnv(parsed.value))
    expect(fs.readFileSync(envFile(), 'utf8')).toContain('blog_post')
  })

  it('does not rewrite an unchanged file', async () => {
    // MUTATION: write unconditionally. The mtime moves.
    await run(() => runTypes({}, { cwd: project.root }))
    const past = new Date('2020-01-01T00:00:00Z')
    fs.utimesSync(envFile(), past, past)

    await run(() => runTypes({}, { cwd: project.root }))

    expect(fs.statSync(envFile()).mtime.getTime()).toBe(past.getTime())
  })

  it('exits 1 and leaves the file untouched when schemas fail to parse', async () => {
    // MUTATION: write the file before checking the parse result.
    fs.mkdirSync(path.dirname(envFile()), { recursive: true })
    fs.writeFileSync(envFile(), '// old\n')
    fs.writeFileSync(
      path.join(project.schemas, 'content-types', 'content--broken.json'),
      '{ not json'
    )

    const result = await run(() => runTypes({}, { cwd: project.root }))

    expect(result.exitCode).toBe(1)
    expect(fs.readFileSync(envFile(), 'utf8')).toBe('// old\n')
  })

  it('warns when tsconfig does not include src, and stops warning once "src" is added', async () => {
    // MUTATION: drop the tsconfig warning, or never accept "src" as covering.
    writeTsconfig(JSON.stringify({ include: ['manguito.config.ts'] }))
    const before = await run(() => runTypes({}, { cwd: project.root }))
    expect(before.exitCode).toBeNull()
    expect(before.stdout).toContain(NO_TSCONFIG_SRC)
    expect(before.stdout).toContain('Add "src" to the "include" array in tsconfig.json.')

    writeTsconfig(JSON.stringify({ include: ['manguito.config.ts', 'src'] }))
    const after = await run(() => runTypes({}, { cwd: project.root }))
    expect(after.stdout).not.toContain(NO_TSCONFIG_SRC)
  })

  it('reads a tsconfig with comments and trailing commas', async () => {
    // MUTATION: parse tsconfig with JSON.parse inside try/catch returning null.
    // The commented file then reads as unreadable and the warning never appears.
    writeTsconfig(`{
      // a comment
      "compilerOptions": { "strict": true, },
      "include": ["manguito.config.ts", /* inline */ "other",],
    }`)
    const skipped = await run(() => runTypes({}, { cwd: project.root }))
    expect(skipped.exitCode).toBeNull()
    expect(skipped.stdout).toContain(NO_TSCONFIG_SRC)

    writeTsconfig(`{
      // a comment
      "compilerOptions": { "strict": true, },
      "include": ["src", /* inline */ "manguito.config.ts",],
    }`)
    const included = await run(() => runTypes({}, { cwd: project.root }))
    expect(included.exitCode).toBeNull()
    expect(included.stdout).not.toContain(NO_TSCONFIG_SRC)
  })
})
