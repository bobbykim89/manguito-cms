import type { Command } from 'commander'
import { resolveConfig } from '../utils/config.js'
import { loadEnvFile } from '../utils/env.js'
import { checkRegistry } from '../utils/schema-checks.js'
import { parseProjectSchemas } from '../utils/registry.js'
import { printSuccess, printValidationErrors, printWarning } from '../utils/error.js'
import { tsconfigLoadsManguitoEnv, writeManguitoEnv } from '../utils/manguito-env-file.js'
import { MANGUITO_ENV_PATH } from '../codegen/manguito-env.js'

// Covers both causes tsconfigLoadsManguitoEnv reports: "include" (or
// "files") missing the file, and "exclude" removing it.
export const TSCONFIG_HINT =
  'Add "src" to the "include" array in tsconfig.json, and make sure "exclude" does not remove it.'

export function registerTypes(program: Command): void {
  program
    .command('types')
    .description(`Generate ${MANGUITO_ENV_PATH} from the schemas`)
    .option('--env <path>', 'path to .env file to load')
    .action(async (options: { env?: string }) => {
      await runTypes(options, { cwd: process.cwd() })
    })
}

export async function runTypes(
  options: { env?: string },
  deps: { cwd: string }
): Promise<void> {
  const { cwd } = deps
  loadEnvFile(options.env)
  const config = await resolveConfig(cwd)

  const parsed = parseProjectSchemas(cwd, config)
  const errors = parsed.ok
    ? checkRegistry(parsed.value, config.api.media?.max_file_size)
    : [...parsed.errors]
  if (!parsed.ok || errors.length > 0) {
    printValidationErrors(errors, 'Validation errors', 'manguito types')
    process.exit(1)
  }

  const wrote = await writeManguitoEnv(cwd, parsed.value)
  printSuccess(wrote ? `Wrote ${MANGUITO_ENV_PATH}` : `${MANGUITO_ENV_PATH} is up to date`)
  await warnIfTsconfigSkipsEnv(cwd)
}

export async function warnIfTsconfigSkipsEnv(cwd: string): Promise<void> {
  if ((await tsconfigLoadsManguitoEnv(cwd)) === false) {
    printWarning(
      `tsconfig.json does not include ${MANGUITO_ENV_PATH}, so its types have no effect.`,
      TSCONFIG_HINT
    )
  }
}
