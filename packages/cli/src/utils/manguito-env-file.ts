import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import type { SchemaRegistry } from '@bobbykim/manguito-cms-core'
import { generateManguitoEnv, MANGUITO_ENV_PATH } from '../codegen/manguito-env.js'

/** Writes src/manguito-env.d.ts only when its content would change. Returns whether it wrote. */
export async function writeManguitoEnv(cwd: string, registry: SchemaRegistry): Promise<boolean> {
  const file = path.join(cwd, MANGUITO_ENV_PATH)
  const next = generateManguitoEnv(registry)
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === next) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, next)
  return true
}

/** Compares the file with what would be generated, ignoring CRLF and nothing else. */
export function checkManguitoEnv(
  cwd: string,
  registry: SchemaRegistry
): 'current' | 'stale' | 'missing' {
  const file = path.join(cwd, MANGUITO_ENV_PATH)
  if (!fs.existsSync(file)) return 'missing'
  const actual = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  return actual === generateManguitoEnv(registry) ? 'current' : 'stale'
}

const COVERING = new Set(['src', 'src/**/*', 'src/**', '**/*', MANGUITO_ENV_PATH])

function covers(entry: unknown): boolean {
  if (typeof entry !== 'string') return false
  return COVERING.has(entry.replace(/^\.\//, '').replace(/\/$/, ''))
}

/** Whether tsconfig.json loads the file; null when there is no readable tsconfig. */
export function tsconfigLoadsManguitoEnv(cwd: string): boolean | null {
  const file = path.join(cwd, 'tsconfig.json')
  if (!fs.existsSync(file)) return null
  const read = ts.readConfigFile(file, ts.sys.readFile)
  if (read.error !== undefined || typeof read.config !== 'object' || read.config === null) {
    return null
  }
  const config = read.config as { include?: unknown; files?: unknown }
  if (config.include === undefined) return true
  const include = Array.isArray(config.include) ? config.include : []
  const files = Array.isArray(config.files) ? config.files : []
  return include.some(covers) || files.some(covers)
}
