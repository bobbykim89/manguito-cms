import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import type { SchemaRegistry } from '@bobbykim/manguito-cms-core'
import { generateManguitoEnv, MANGUITO_ENV_PATH } from '../codegen/manguito-env.js'

// The file as written, with CRLF read as LF: a Windows checkout with
// core.autocrlf holds the same content as the generator's LF output. Null when
// the file doesn't exist.
function readManguitoEnv(file: string): string | null {
  if (!fs.existsSync(file)) return null
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
}

/** Writes src/manguito-env.d.ts only when its content would change, ignoring CRLF. Returns whether it wrote. */
export async function writeManguitoEnv(cwd: string, registry: SchemaRegistry): Promise<boolean> {
  const file = path.join(cwd, MANGUITO_ENV_PATH)
  const next = generateManguitoEnv(registry)
  if (readManguitoEnv(file) === next) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, next)
  return true
}

/** Compares the file with what would be generated, ignoring CRLF and nothing else. */
export function checkManguitoEnv(
  cwd: string,
  registry: SchemaRegistry
): 'current' | 'stale' | 'missing' {
  const actual = readManguitoEnv(path.join(cwd, MANGUITO_ENV_PATH))
  if (actual === null) return 'missing'
  return actual === generateManguitoEnv(registry) ? 'current' : 'stale'
}

/**
 * Whether tsconfig.json loads the file, resolved as TypeScript does (include
 * globs, exclude, files, extends). Null when there is no readable tsconfig, or
 * when the file doesn't exist yet: TypeScript lists only files that exist, and
 * `validate`'s missing-file warning covers that case.
 */
export function tsconfigLoadsManguitoEnv(cwd: string): boolean | null {
  const file = path.join(cwd, 'tsconfig.json')
  const env = path.join(cwd, MANGUITO_ENV_PATH)
  if (!fs.existsSync(file) || !fs.existsSync(env)) return null
  const read = ts.readConfigFile(file, ts.sys.readFile)
  if (read.error !== undefined || typeof read.config !== 'object' || read.config === null) {
    return null
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, cwd, undefined, file)
  const target = toPosix(path.resolve(env))
  return parsed.fileNames.some((name) => toPosix(path.resolve(name)) === target)
}

function toPosix(file: string): string {
  return file.replace(/\\/g, '/')
}
