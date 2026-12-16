import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { searchForWorkspaceRoot } from 'vite'
import type { InlineConfig } from 'vite'

/**
 * The Vite config `manguito dev` serves the admin SPA with. Its `define`
 * overrides the admin package's own vite.config.ts, which hard-codes '/admin'
 * and '/api': the SPA composes every route and admin API call from these, so
 * they must match what the server serves. Takes normalized prefixes.
 */
export function createDevViteConfig(
  cwd: string,
  prefixes: { adminPrefix: string; apiPrefix: string },
): InlineConfig {
  return {
    root: resolveAdminRoot(cwd),
    server: {
      middlewareMode: true,
      // The admin package (Vite root) lives deep in node_modules/.pnpm, so Vite's
      // default file-serving allow list does not cover sibling deps like the
      // @fontsource font files. Allow the project root (covers cwd/node_modules
      // in installed projects) and the workspace root (covers hoisted deps +
      // packages/admin in the monorepo).
      fs: { allow: [searchForWorkspaceRoot(cwd), cwd] },
    },
    appType: 'spa',
    define: {
      __ADMIN_PREFIX__: JSON.stringify(prefixes.adminPrefix),
      __API_PREFIX__: JSON.stringify(prefixes.apiPrefix),
    },
    logLevel: 'warn',
  }
}

// Resolves the admin package's source directory from the project being served.
// Uses package.json resolution (exported via ./package.json) so it works both
// in pnpm workspaces (symlinked) and real installs.
function resolveAdminRoot(cwd: string): string {
  const cwdRequire = createRequire(join(cwd, 'package.json'))
  const adminPkgJson = cwdRequire.resolve('@bobbykim/manguito-cms-admin/package.json')
  return dirname(adminPkgJson)
}
