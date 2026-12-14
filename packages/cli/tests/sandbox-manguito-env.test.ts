import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseProjectSchemas } from '../src/utils/registry.js'
import { generateManguitoEnv, MANGUITO_ENV_PATH } from '../src/codegen/manguito-env.js'
import { FOLDERS } from './support/temp-project.js'

// The sandbox commits its generated src/manguito-env.d.ts, and its resolvers
// type-check against it. Nothing in CI runs `manguito types` there, so this
// test is what catches a schema or generator change that leaves it stale.
const SANDBOX = path.resolve(__dirname, '../../../apps/sandbox')

describe('apps/sandbox manguito-env.d.ts', () => {
  it('matches what the generator makes from the sandbox schemas', () => {
    // MUTATION: change a sandbox schema or the generator without running
    // `manguito types` in apps/sandbox. The committed file then differs.
    const parsed = parseProjectSchemas(SANDBOX, {
      schema: { base_path: './schemas', folders: FOLDERS },
    } as never)
    if (!parsed.ok) throw new Error(`sandbox schemas failed to parse: ${JSON.stringify(parsed.errors)}`)

    const committed = fs
      .readFileSync(path.join(SANDBOX, MANGUITO_ENV_PATH), 'utf8')
      .replace(/\r\n/g, '\n')

    expect(committed, 'run `pnpm exec manguito types --env .env` in apps/sandbox').toBe(
      generateManguitoEnv(parsed.value)
    )
  })
})
