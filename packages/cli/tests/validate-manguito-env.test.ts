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

import { runValidate } from '../src/commands/validate.js'
import { runTypes } from '../src/commands/types.js'
import { MANGUITO_ENV_PATH } from '../src/codegen/manguito-env.js'

const title = { name: 'title', label: 'Title', type: 'text/plain', required: false }
const STALE = 'src/manguito-env.d.ts is out of date with the schemas.'
const MISSING = 'src/manguito-env.d.ts is missing, so programmatic resolvers are not typed.'

beforeEach(() => {
  project = makeTempProject()
  project.writeType('content--blog_post', [title])
})
afterEach(() => {
  project.cleanup()
})

const envFile = (): string => path.join(project.root, MANGUITO_ENV_PATH)
const validate = () => run(() => runValidate({}, { cwd: project.root }))
const types = () => run(() => runTypes({}, { cwd: project.root }))

describe('manguito validate — manguito-env.d.ts', () => {
  it('fails on a stale file, and passes after manguito types', async () => {
    // MUTATION: ignore a stale file in runValidate.
    await types()
    project.writeType('content--blog_post', [title, { ...title, name: 'subtitle', label: 'Sub' }])

    const stale = await validate()
    expect(stale.exitCode).toBe(1)
    expect(stale.stderr).toContain(STALE)
    expect(stale.stderr).toContain('Run `manguito types` to regenerate it, then commit it.')

    await types()
    const fixed = await validate()
    expect(fixed.exitCode).toBeNull()
    expect(fixed.stderr).not.toContain(STALE)
  })

  it('warns on a missing file without failing, and stops warning after manguito types', async () => {
    // MUTATION: treat a missing file as an error, or never warn.
    const missing = await validate()
    expect(missing.exitCode).toBeNull()
    expect(missing.stdout).toContain(MISSING)
    expect(missing.stdout).toContain('Run `manguito types` to generate it, then commit it.')

    await types()
    const fixed = await validate()
    expect(fixed.exitCode).toBeNull()
    expect(fixed.stdout).not.toContain(MISSING)
  })

  it('ignores CRLF line endings', async () => {
    // MUTATION: compare bytes without normalising CRLF.
    await types()
    fs.writeFileSync(envFile(), fs.readFileSync(envFile(), 'utf8').replace(/\n/g, '\r\n'))

    const result = await validate()

    expect(result.exitCode).toBeNull()
    expect(result.stderr).not.toContain(STALE)
  })

  it('fails when the file lists an extra schema', async () => {
    // MUTATION: check only that every real schema appears in the file (subset check).
    project.writeType('content--ghost', [title], 'ghosts')
    await types()
    fs.rmSync(path.join(project.schemas, 'content-types', 'content--ghost.json'))

    const result = await validate()

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(STALE)
  })

  it('warns when tsconfig does not include src, and stops warning once "src" is added', async () => {
    // MUTATION: remove warnIfTsconfigSkipsEnv(cwd) from runValidate.
    await types()
    const tsconfig = path.join(project.root, 'tsconfig.json')
    const NO_SRC = 'tsconfig.json does not include src/manguito-env.d.ts, so its types have no effect.'
    fs.writeFileSync(tsconfig, JSON.stringify({ include: ['manguito.config.ts'] }))

    const warned = await validate()
    expect(warned.exitCode).toBeNull()
    expect(warned.stdout).toContain(NO_SRC)
    expect(warned.stdout).toContain(
      'Add "src" to the "include" array in tsconfig.json, and make sure "exclude" does not remove it.'
    )

    fs.writeFileSync(tsconfig, JSON.stringify({ include: ['manguito.config.ts', 'src'] }))
    const fixed = await validate()
    expect(fixed.stdout).not.toContain(NO_SRC)
  })

  it('leaves the tsconfig warning to the missing-file warning while the file does not exist', async () => {
    // MUTATION: check tsconfig even when the file is missing. Only the
    // missing-file warning applies until `manguito types` writes the file,
    // which then runs the tsconfig check itself.
    fs.writeFileSync(path.join(project.root, 'tsconfig.json'), JSON.stringify({ include: ['manguito.config.ts'] }))

    const result = await validate()

    expect(result.exitCode).toBeNull()
    expect(result.stdout).toContain(MISSING)
    expect(result.stdout).not.toContain('does not include src/manguito-env.d.ts')
  })
})
