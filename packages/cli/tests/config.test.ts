import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/utils/config.js'

class ExitCalled extends Error {}

function writeConfig(dir: string, apiPrefix: string, adminPrefix: string): void {
  writeFileSync(
    join(dir, 'manguito.config.ts'),
    `export default { db: {}, storage: {}, server: {}, api: { prefix: ${JSON.stringify(apiPrefix)} }, admin: { prefix: ${JSON.stringify(adminPrefix)} } }\n`
  )
}

describe('resolveConfig — admin and api prefixes', () => {
  let dir: string
  let stderr: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'manguito-config-'))
    stderr = ''
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr += String(chunk)
      return true
    })
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new ExitCalled()
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  it('stops with a guided error when admin.prefix is /uploads', async () => {
    // MUTATION: drop the /uploads check from findPrefixOverlap. The build then
    // succeeds, and the uploads handler hides every admin page (#182).
    writeConfig(dir, '/api', '/uploads')
    await expect(resolveConfig(dir)).rejects.toBeInstanceOf(ExitCalled)
    expect(stderr).toContain('admin.prefix "/uploads" overlaps "/uploads"')
    expect(stderr).toContain('such as "/admin"')
  })

  it('stops with a guided error when admin.prefix overlaps api.prefix', async () => {
    // MUTATION: drop the overlap check from resolveConfig, so `manguito build`
    // succeeds and the deployed server throws on every cold start.
    writeConfig(dir, '/api', 'api/admin/')
    await expect(resolveConfig(dir)).rejects.toBeInstanceOf(ExitCalled)
    expect(stderr).toContain('admin.prefix "/api/admin" overlaps api.prefix "/api"')
    expect(stderr).toContain('such as "/admin"')
  })

  it('accepts the config once admin.prefix follows the suggestion', async () => {
    // MUTATION: refuse any admin.prefix other than the default, or compare
    // un-normalized prefixes so "/admin/" next to "/api" still fails.
    writeConfig(dir, '/api', '/admin/')
    const config = await resolveConfig(dir)
    expect(config.admin.prefix).toBe('/admin/')
    expect(stderr).toBe('')
  })
})
