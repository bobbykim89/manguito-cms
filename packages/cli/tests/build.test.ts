import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../src/utils/env.js', () => ({ loadEnvFile: vi.fn() }))
vi.mock('../src/utils/config.js', () => ({
  resolveConfig: vi.fn().mockResolvedValue({
    schema: { base_path: 'schemas', dir: '/fake/schemas' },
    db: {},
    storage: {},
    server: {},
    api: { prefix: '/api', media: undefined },
    admin: { prefix: '/admin' },
    programmatic: { dir: './src/programmatic' },
  }),
}))
vi.mock('@bobbykim/manguito-cms-core', () => ({
  walkSchemaDirectory: vi.fn().mockReturnValue({ ok: true, value: [] }),
  parseSchema: vi.fn(),
  parseRoles: vi.fn().mockReturnValue({ ok: true, value: [] }),
  parseRoutes: vi.fn().mockReturnValue({ ok: true, value: [] }),
  buildSchemaRegistry: vi.fn().mockReturnValue({}),
  loadSchemaFile: vi.fn().mockReturnValue({ ok: true, value: '{}' }),
  loadVersionSnapshots: vi.fn().mockReturnValue({ ok: true, value: [] }),
  findSchemaDeprecations: vi.fn().mockReturnValue([]),
  validateCrossReferences: vi.fn().mockReturnValue([]),
  computeVersionModel: vi.fn().mockReturnValue({
    ok: true,
    value: { current: 'v1', live: ['v1'], union: {}, projections: {} },
  }),
}))
vi.mock('../src/codegen/registry.js', () => ({ generateSchemaRegistry: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/codegen/forms.js', () => ({ generateForms: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/codegen/server-entries.js', () => ({ generateServerEntries: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/codegen/programmatic-registry.js', () => ({ generateProgrammaticRegistry: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/codegen/version-model.js', () => ({ generateVersionModel: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/utils/schema-config.js', () => ({
  resolveSchemaConfig: vi.fn().mockReturnValue({ base_path: '/fake/schemas', folders: {} }),
}))
vi.mock('vite', () => ({ build: vi.fn().mockResolvedValue(undefined) }))
vi.mock('tsup', () => ({ build: vi.fn().mockResolvedValue(undefined) }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, mkdirSync: vi.fn(), writeFileSync: vi.fn() }
})

import { runBuild } from '../src/commands/build.js'
import {
  walkSchemaDirectory,
  parseSchema,
  parseRoles,
  parseRoutes,
  buildSchemaRegistry,
  loadSchemaFile,
  loadVersionSnapshots,
  computeVersionModel,
  findSchemaDeprecations,
  validateCrossReferences,
} from '@bobbykim/manguito-cms-core'
import { generateSchemaRegistry } from '../src/codegen/registry.js'
import { generateForms } from '../src/codegen/forms.js'
import { generateVersionModel } from '../src/codegen/version-model.js'
import { generateProgrammaticRegistry } from '../src/codegen/programmatic-registry.js'
import { generateServerEntries } from '../src/codegen/server-entries.js'
import { build as viteBuild } from 'vite'
import { build as tsupBuild } from 'tsup'
import { resolveConfig } from '../src/utils/config.js'
import { resolveSchemaConfig } from '../src/utils/schema-config.js'

const FAKE_CWD = '/fake/project'

describe('runBuild', () => {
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
      programmatic: { dir: './src/programmatic' },
    } as never)
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [] })
    vi.mocked(loadSchemaFile).mockReturnValue({ ok: true, value: '{}' })
    vi.mocked(parseRoles).mockReturnValue({ ok: true, value: [] } as never)
    vi.mocked(parseRoutes).mockReturnValue({ ok: true, value: [] } as never)
    // The real buildSchemaRegistry keeps every schema it is given in all_schemas.
    vi.mocked(buildSchemaRegistry).mockImplementation(((schemas: unknown[]) => ({
      content_types: {}, paragraph_types: {}, taxonomy_types: {}, enum_types: {}, all_schemas: schemas,
    })) as never)
    vi.mocked(resolveSchemaConfig).mockReturnValue({ base_path: '/fake/schemas', folders: {} } as never)
    vi.mocked(loadVersionSnapshots).mockReturnValue({ ok: true, value: [] } as never)
    vi.mocked(computeVersionModel).mockReturnValue({
      ok: true,
      value: { current: 'v1', live: ['v1'], union: {}, projections: {} },
    } as never)
    vi.mocked(findSchemaDeprecations).mockReturnValue([])
    vi.mocked(validateCrossReferences).mockReturnValue([])
    vi.mocked(generateSchemaRegistry).mockResolvedValue(undefined)
    vi.mocked(generateForms).mockResolvedValue(undefined)
    vi.mocked(generateVersionModel).mockResolvedValue(undefined)
    vi.mocked(viteBuild).mockResolvedValue({} as never)
    vi.mocked(tsupBuild).mockResolvedValue([] as never)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })

  it('calls all codegen steps in correct order when schemas are valid', async () => {
    const callOrder: string[] = []
    vi.mocked(generateSchemaRegistry).mockImplementation(async () => { callOrder.push('registry'); })
    vi.mocked(generateForms).mockImplementation(async () => { callOrder.push('forms'); })
    vi.mocked(viteBuild).mockImplementation(async () => { callOrder.push('vite'); return {} as never })
    vi.mocked(tsupBuild).mockImplementation(async () => { callOrder.push('tsup'); return [] as never })

    await runBuild({}, { cwd: FAKE_CWD })

    expect(callOrder).toEqual(['registry', 'forms', 'vite', 'tsup'])
  })

  it('gives the generated server the prefix the api serves', async () => {
    // MUTATION: pass config.api.prefix through unnormalized (#162). An empty
    // prefix then makes the built server send every request, admin pages
    // included, to the API.
    vi.mocked(resolveConfig).mockResolvedValue({
      schema: { base_path: 'schemas', dir: '/fake/schemas' },
      db: {},
      storage: {},
      server: {},
      api: { prefix: '', media: undefined },
      admin: { prefix: '/admin' },
      programmatic: { dir: './src/programmatic' },
    } as never)
    // Run the real generator on what build passes it, into a temp dir: the
    // assertion is on the server file a project would actually ship.
    const { generateServerEntries: realGenerate } = await vi.importActual<
      typeof import('../src/codegen/server-entries.js')
    >('../src/codegen/server-entries.js')
    const outDir = await mkdtemp(join(tmpdir(), 'manguito-build-prefix-'))
    vi.mocked(generateServerEntries).mockImplementation((options) => realGenerate(options, outDir))

    try {
      await runBuild({}, { cwd: FAKE_CWD })

      const server = await readFile(join(outDir, 'server.ts'), 'utf8')
      expect(server).toContain('const API_PREFIX = "/api"')
      expect(server).toContain('if (isBackendPath(path, { apiPrefix: API_PREFIX, adminPrefix: ADMIN_PREFIX })) {')
    } finally {
      await rm(outDir, { recursive: true, force: true })
    }
    // MUTATION: leave the admin bundle's __API_PREFIX__ define on the raw value.
    // The admin build is Vite's, so its input is the boundary this test owns.
    expect(vi.mocked(viteBuild).mock.calls[0]![0]!.define).toHaveProperty('__API_PREFIX__', '"/api"')
  })

  it('serves the admin panel and its API under the normalized admin prefix', async () => {
    // MUTATION: pass config.admin.prefix raw. 'dashboard/' then becomes Vite's
    // base 'dashboard//', and the server's ADMIN_PREFIX disagrees with the
    // prefix createCmsApp normalizes (#171).
    vi.mocked(resolveConfig).mockResolvedValue({
      schema: { base_path: 'schemas', dir: '/fake/schemas' },
      db: {},
      storage: {},
      server: {},
      api: { prefix: '/api', media: undefined },
      admin: { prefix: 'dashboard/' },
      programmatic: { dir: './src/programmatic' },
    } as never)
    const { generateServerEntries: realGenerate } = await vi.importActual<
      typeof import('../src/codegen/server-entries.js')
    >('../src/codegen/server-entries.js')
    const outDir = await mkdtemp(join(tmpdir(), 'manguito-build-admin-prefix-'))
    vi.mocked(generateServerEntries).mockImplementation((options) => realGenerate(options, outDir))

    try {
      await runBuild({}, { cwd: FAKE_CWD })

      const server = await readFile(join(outDir, 'server.ts'), 'utf8')
      expect(server).toContain('const ADMIN_PREFIX = "/dashboard"')
      // Lambda and Vercel reach createCmsApp only through appSetup's options.
      for (const entry of ['server.ts', 'handler.ts', 'vercel.ts']) {
        expect(await readFile(join(outDir, entry), 'utf8'), entry).toContain('adminPrefix: config.admin.prefix,')
      }
    } finally {
      await rm(outDir, { recursive: true, force: true })
    }
    const vite = vi.mocked(viteBuild).mock.calls[0]![0]!
    expect(vite.base).toBe('/dashboard/')
    expect(vite.define).toHaveProperty('__ADMIN_PREFIX__', '"/dashboard"')
  })

  it('lists all parse errors and calls process.exit(1) without running codegen', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [
      { raw: '{}', schema_type: 'content-type' as const, path: 'schemas/blog-post.json' },
      { raw: '{}', schema_type: 'content-type' as const, path: 'schemas/article.json' },
    ]})
    vi.mocked(parseSchema)
      .mockReturnValueOnce({ ok: false, errors: [{ file: 'schemas/blog-post.json', message: 'unknown field type "richtext"' }] } as never)
      .mockReturnValueOnce({ ok: false, errors: [{ file: 'schemas/article.json', message: 'references unknown content type' }] } as never)

    await expect(runBuild({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('blog-post.json'))
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('article.json'))
    expect(generateSchemaRegistry).not.toHaveBeenCalled()
    expect(viteBuild).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })

  it('prints schema deprecations', async () => {
    // MUTATION: drop printSchemaDeprecations from runBuild. A deprecated schema
    // construct then builds without telling the author. Warnings go to stdout.
    vi.mocked(findSchemaDeprecations).mockReturnValue([{
      source_file: 'schemas/content-types/post.json',
      type_name: 'post',
      field_name: 'tags',
      message: 'uses a deprecated construct',
    }])

    await runBuild({}, { cwd: FAKE_CWD })

    expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('uses a deprecated construct'))
  })

  it('stops on schema reference errors before any codegen write', async () => {
    // MUTATION: skip validateCrossReferences in runBuild (only `manguito
    // validate` ran it before #65). A paragraph many-to-many reference then
    // builds, and its links are silently dropped at runtime.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(validateCrossReferences).mockReturnValue([{ file: 'schemas/paragraph-types/paragraph--card.json', code: 'UNSUPPORTED_RELATION', message: 'Field "tags" in "paragraph--card" is a many-to-many reference' }] as never)

    await expect(runBuild({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('paragraph--card'))
    expect(generateSchemaRegistry).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })

  it('prints the "Schema parse errors" heading and exits 1 when a schema fails to parse', async () => {
    // MUTATION: the loader's caller prints a different heading, or never exits.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [
      { raw: '{}', schema_type: 'content-type' as const, path: 'schemas/blog-post.json' },
    ]})
    vi.mocked(parseSchema).mockReturnValueOnce({ ok: false, errors: [{ file: 'schemas/blog-post.json', message: 'bad' }] } as never)

    await expect(runBuild({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('Schema parse errors'))
    exitSpy.mockRestore()
  })

  it('prints the parsed counts, including enum types', async () => {
    // MUTATION: count from the wrong list, or drop the enum part: the line then differs.
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [
      { raw: '{}', schema_type: 'content-type' as const, path: 'schemas/post.json' },
      { raw: '{}', schema_type: 'enum-type' as const, path: 'schemas/status.json' },
    ]})
    vi.mocked(parseSchema)
      .mockReturnValueOnce({ ok: true, schema: { schema_type: 'content-type', name: 'post' } } as never)
      .mockReturnValueOnce({ ok: true, schema: { schema_type: 'enum-type', name: 'status' } } as never)

    await runBuild({}, { cwd: FAKE_CWD })

    expect(process.stdout.write).toHaveBeenCalledWith(
      expect.stringContaining('Schemas parsed (1 content types, 0 paragraph types, 0 taxonomy types, 1 enum types)')
    )
  })

  it('leaves declaration files out of the generated resolver registry', async () => {
    // MUTATION: drop the .d.ts skip from build's resolver filter. With
    // programmatic.dir at ./src, the generated registry then imports
    // src/manguito-env.d.ts as a resolver.
    const project = await mkdtemp(join(tmpdir(), 'build-prog-'))
    const out = join(project, 'generated')
    // The real generator, writing to a folder of the test's own: build's
    // mkdirSync is mocked, so its own generated dir never exists here.
    const actual = await vi.importActual<typeof import('../src/codegen/programmatic-registry.js')>(
      '../src/codegen/programmatic-registry.js'
    )
    vi.mocked(generateProgrammaticRegistry).mockImplementationOnce((files) =>
      actual.generateProgrammaticRegistry(files, out)
    )
    try {
      await mkdir(out, { recursive: true })
      await mkdir(join(project, 'src'), { recursive: true })
      await writeFile(join(project, 'src', 'reading-time.ts'), 'export default {}\n')
      await writeFile(join(project, 'src', 'manguito-env.d.ts'), 'export {}\n')
      vi.mocked(resolveConfig).mockResolvedValue({
        schema: { base_path: 'schemas', dir: '/fake/schemas' },
        db: {},
        storage: {},
        server: {},
        api: { prefix: '/api', media: undefined },
        admin: { prefix: '/admin' },
        programmatic: { dir: './src' },
      } as never)

      await runBuild({}, { cwd: project })

      const registry = await readFile(join(out, 'programmatic-registry.ts'), 'utf8')
      expect(registry).toMatch(/import def0 from '[^']*src\/reading-time\.js'/)
      expect(registry).not.toContain('manguito-env')
      expect(registry.match(/^import def/gm)).toHaveLength(1)
    } finally {
      await rm(project, { recursive: true, force: true })
    }
  })

  it('calls process.exit(1) with error message when roles.json fails to parse', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(loadSchemaFile)
      .mockReturnValueOnce({ ok: true, value: '{}' }) // schema walk returns empty, loadSchemaFile called for roles first
    vi.mocked(parseRoles).mockReturnValueOnce({
      ok: false,
      errors: [{ file: 'roles.json', message: 'duplicate hierarchy_level' }],
    } as never)

    await expect(runBuild({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('roles.json'))
    exitSpy.mockRestore()
  })
})
