import fs from 'node:fs'
import path from 'node:path'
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
 * globs, exclude, files, extends), or a tsconfig it references does, as in a
 * solution-style root with `"files": []`. Null when there is no readable
 * tsconfig, or when the file doesn't exist yet: TypeScript lists only files
 * that exist, and `validate`'s missing-file warning covers that case.
 *
 * TypeScript loads here, not at module scope: every command shares this
 * module's import graph, and `manguito start` has no use for the compiler.
 */
export async function tsconfigLoadsManguitoEnv(cwd: string): Promise<boolean | null> {
  const file = path.join(cwd, 'tsconfig.json')
  const env = path.join(cwd, MANGUITO_ENV_PATH)
  if (!fs.existsSync(file) || !fs.existsSync(env)) return null
  const { default: ts } = await import('typescript')
  const target = toPosix(path.resolve(env))
  const seen = new Set<string>()

  // Null when this config can't be read; a reference that can't be read
  // loads nothing, but leaves the root's answer standing.
  function loads(config: string): boolean | null {
    seen.add(toPosix(path.resolve(config)))
    const read = ts.readConfigFile(config, ts.sys.readFile)
    if (read.error !== undefined || typeof read.config !== 'object' || read.config === null) {
      return null
    }
    const parsed = ts.parseJsonConfigFileContent(
      read.config, ts.sys, path.dirname(config), undefined, config
    )
    if (parsed.fileNames.some((name) => toPosix(path.resolve(name)) === target)) return true
    return (parsed.projectReferences ?? []).some((ref) => {
      const next = ts.resolveProjectReferencePath(ref)
      return !seen.has(toPosix(path.resolve(next))) && loads(next) === true
    })
  }

  return loads(file)
}

function toPosix(file: string): string {
  return file.replace(/\\/g, '/')
}
