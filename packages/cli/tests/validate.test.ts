import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../src/utils/env.js', () => ({ loadEnvFile: vi.fn() }))
vi.mock('../src/utils/manguito-env-file.js', () => ({
  checkManguitoEnv: vi.fn(() => 'current'),
  tsconfigLoadsManguitoEnv: vi.fn(() => null),
}))
vi.mock('../src/utils/config.js', () => ({
  resolveConfig: vi.fn().mockResolvedValue({
    schema: { base_path: 'schemas', dir: '/fake/schemas' },
    db: {},
    storage: {},
    server: {},
    api: { prefix: '/api', media: undefined },
    admin: { prefix: '/admin' },
  }),
}))
vi.mock('@bobbykim/manguito-cms-db', () => ({
  findConstraintNameCollisions: vi.fn().mockReturnValue([]),
}))
vi.mock('@bobbykim/manguito-cms-core', () => ({
  walkSchemaDirectory: vi.fn().mockReturnValue({ ok: true, value: [] }),
  parseSchema: vi.fn(),
  parseRoles: vi.fn().mockReturnValue({ ok: true, value: [] }),
  parseRoutes: vi.fn().mockReturnValue({ ok: true, value: [] }),
  buildSchemaRegistry: vi.fn().mockReturnValue({}),
  validateCrossReferences: vi.fn().mockReturnValue([]),
  loadSchemaFile: vi.fn().mockReturnValue({ ok: true, value: '{}' }),
  loadVersionSnapshots: vi.fn().mockReturnValue({ ok: true, value: [] }),
  findSchemaDeprecations: vi.fn().mockReturnValue([]),
  computeVersionModel: vi.fn().mockReturnValue({
    ok: true,
    value: { current: 'v1', live: ['v1'], union: {}, projections: {} },
  }),
}))

import { runValidate } from '../src/commands/validate.js'
import {
  walkSchemaDirectory,
  parseSchema,
  parseRoles,
  parseRoutes,
  buildSchemaRegistry,
  loadSchemaFile,
  validateCrossReferences,
  loadVersionSnapshots,
  computeVersionModel,
  findSchemaDeprecations,
} from '@bobbykim/manguito-cms-core'
import { findConstraintNameCollisions } from '@bobbykim/manguito-cms-db'
import { resolveConfig } from '../src/utils/config.js'

const FAKE_CWD = '/fake/project'

describe('runValidate', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    // Re-establish defaults after reset
    vi.mocked(resolveConfig).mockResolvedValue({
      schema: { base_path: 'schemas', dir: '/fake/schemas' },
      db: {},
      storage: {},
      server: {},
      api: { prefix: '/api', media: undefined },
      admin: { prefix: '/admin' },
    } as never)
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [] })
    vi.mocked(loadSchemaFile).mockReturnValue({ ok: true, value: '{}' })
    vi.mocked(parseRoles).mockReturnValue({ ok: true, value: [] } as never)
    vi.mocked(parseRoutes).mockReturnValue({ ok: true, value: [] } as never)
    // The real buildSchemaRegistry keeps every schema it is given in all_schemas.
    vi.mocked(buildSchemaRegistry).mockImplementation(((schemas: unknown[]) => ({
      all_schemas: schemas, enum_types: {},
    })) as never)
    vi.mocked(validateCrossReferences).mockReturnValue([])
    vi.mocked(findConstraintNameCollisions).mockReturnValue([])
    vi.mocked(loadVersionSnapshots).mockReturnValue({ ok: true, value: [] })
    vi.mocked(computeVersionModel).mockReturnValue({
      ok: true,
      value: { current: 'v1', live: ['v1'], union: {}, projections: {} },
    } as never)
    vi.mocked(findSchemaDeprecations).mockReturnValue([])
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })

  it('exits 0 and prints success when all files are valid', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })

    // No errors — all mocks return success by default
    await runValidate({}, { cwd: FAKE_CWD })

    expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('No errors found'))
    expect(exitSpy).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })

  it('exits 1 and lists the error when a schema file fails to parse', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [
      { raw: '{}', schema_type: 'content-type' as const, path: 'schemas/blog-post.json' },
    ]})
    vi.mocked(parseSchema).mockReturnValueOnce({
      ok: false,
      errors: [{ file: 'schemas/blog-post.json', message: 'unknown field type "richtext"' }],
    } as never)

    await expect(runValidate({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('blog-post.json'))
    exitSpy.mockRestore()
  })

  it('prints the success counts from the parsed schemas', async () => {
    // MUTATION: count from the wrong list, or the wrong type: the line then differs.
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [
      { raw: '{}', schema_type: 'content-type' as const, path: 'schemas/post.json' },
    ]})
    vi.mocked(parseSchema).mockReturnValueOnce({ ok: true, schema: { schema_type: 'content-type', name: 'post' } } as never)

    await runValidate({}, { cwd: FAKE_CWD })

    expect(process.stdout.write).toHaveBeenCalledWith(
      expect.stringContaining('Schemas valid (1 content types, 0 paragraph types, 0 taxonomy types)')
    )
  })

  it('prints the "Validation errors" heading when a schema fails to parse', async () => {
    // MUTATION: print a different heading for a parse failure.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [
      { raw: '{}', schema_type: 'content-type' as const, path: 'schemas/post.json' },
    ]})
    vi.mocked(parseSchema).mockReturnValueOnce({ ok: false, errors: [{ file: 'schemas/post.json', message: 'bad' }] } as never)

    await expect(runValidate({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('Validation errors'))
    exitSpy.mockRestore()
  })

  it('exits 1 and prints a constraint-name collision', async () => {
    // MUTATION: validate.ts calls validateCrossReferences directly, skipping the collision check, so it exits 0.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(findConstraintNameCollisions).mockReturnValue([
      { file: 'schemas/content-types/post.json', code: 'CONSTRAINT_NAME_COLLISION', message: 'constraint names collide at 63 bytes' },
    ] as never)

    await expect(runValidate({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('constraint names collide at 63 bytes'))
    exitSpy.mockRestore()
  })

  it('exits 1 when roles.json fails to parse', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(parseRoles).mockReturnValueOnce({
      ok: false,
      errors: [{ file: 'roles.json', message: 'duplicate hierarchy_level' }],
    } as never)

    await expect(runValidate({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('roles.json'))
    exitSpy.mockRestore()
  })

  it('exits 1 when routes.json fails to parse', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(parseRoutes).mockReturnValueOnce({
      ok: false,
      errors: [{ file: 'routes.json', message: 'references unknown content type "news_article"' }],
    } as never)

    await expect(runValidate({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('routes.json'))
    exitSpy.mockRestore()
  })

  it('collects and lists all errors from multiple files before exiting', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [
      { raw: '{}', schema_type: 'content-type' as const, path: 'schemas/blog-post.json' },
      { raw: '{}', schema_type: 'content-type' as const, path: 'schemas/article.json' },
    ]})
    vi.mocked(parseSchema)
      .mockReturnValueOnce({ ok: false, errors: [{ file: 'schemas/blog-post.json', message: 'bad field' }] } as never)
      .mockReturnValueOnce({ ok: false, errors: [{ file: 'schemas/article.json', message: 'bad ref' }] } as never)
    vi.mocked(parseRoles).mockReturnValueOnce({
      ok: false,
      errors: [{ file: 'roles.json', message: 'invalid role' }],
    } as never)

    await expect(runValidate({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    // All three files should appear in stderr output
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('blog-post.json'))
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('article.json'))
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('roles.json'))
    exitSpy.mockRestore()
  })

  it('prints a deprecation warning and still exits 0', async () => {
    // MUTATION: route deprecations through printValidationErrors / allErrors.
    // validate then exits 1 on a schema that is valid.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(findSchemaDeprecations).mockReturnValue([
      { source_file: 'post.json', type_name: 'content--post', field_name: 'category', message: 'DEPRECATED-MSG' },
    ])

    await runValidate({}, { cwd: FAKE_CWD })

    expect(process.stdout.write).toHaveBeenCalledWith('⚠ post.json: DEPRECATED-MSG\n')
    expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('No errors found'))
    expect(exitSpy).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })
})
