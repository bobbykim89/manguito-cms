import { describe, it, expect } from 'vitest'
import { resolve } from 'node:path'
import { createServer } from 'vite'
import { createDevViteConfig } from '../src/utils/dev-vite-config.js'

// The cli depends on the admin package, so it resolves the real SPA source
// from here, as `manguito dev` does from a project.
const CLI_ROOT = resolve(import.meta.dirname, '..')

describe('createDevViteConfig', () => {
  it('compiles the admin SPA against admin.prefix, over the admin package\'s own "/admin"', async () => {
    // MUTATION: drop `define` from createDevViteConfig. Real Vite then falls
    // back to packages/admin/vite.config.ts, which hard-codes '/admin', and the
    // SPA calls /admin/api while the server serves /dashboard/api (#171).
    const config = createDevViteConfig(CLI_ROOT, { adminPrefix: '/dashboard', apiPrefix: '/content' })
    const vite = await createServer({ ...config, server: { ...config.server, ws: false } })
    try {
      // In dev, Vite defines these globals in its client env module rather
      // than inlining them, and the SPA reads the globals.
      const env = await vite.transformRequest('/@vite/env')
      expect(env?.code).toContain('"__ADMIN_PREFIX__": "/dashboard"')
      expect(env?.code).toContain('"__API_PREFIX__": "/content"')
      const client = await vite.transformRequest('/src/composables/useApiClient.ts')
      expect(client?.code).toContain('fetch(`${__ADMIN_PREFIX__}/api${path}`')
    } finally {
      await vite.close()
    }
  }, 60_000)
})
