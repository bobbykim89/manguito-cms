import type {
  DbAdapter,
  ManguitoConfig,
  MigrationsConfig,
  ProgrammaticCacheConfig,
  ResolvedManguitoConfig,
  ResolvedProgrammaticCacheConfig,
  ResolvedMigrationsConfig,
  ResolvedSchemaConfig,
  SchemaConfig,
} from './types'

export function defineConfig(config: ManguitoConfig): ResolvedManguitoConfig {
  return {
    name: config.name ?? 'Manguito CMS',
    schema: resolveSchemaConfig(config.schema),
    programmatic: {
      dir: config.programmatic?.dir ?? './src/programmatic',
      cache: resolveProgrammaticCache(config.programmatic?.cache),
    },
    db: config.db,
    migrations: resolveMigrationsConfig(config.migrations, config.db),
    storage: config.storage,
    server: config.server,
    api: config.api,
    admin: config.admin,
  }
}

export const DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES = 10_000

/**
 * The programmatic field cache settings with defaults filled in. Throws on a
 * `max_entries` that isn't a whole number of 0 or more: a fatal setup error
 * (ADR 0001). `createCmsApp` calls this too, for apps that skip defineConfig.
 */
export function resolveProgrammaticCache(
  cache: ProgrammaticCacheConfig | undefined
): ResolvedProgrammaticCacheConfig {
  const maxEntries = cache?.max_entries ?? DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES
  if (!Number.isInteger(maxEntries) || maxEntries < 0) {
    throw new Error(
      `programmatic.cache.max_entries must be a whole number of 0 or more; got ${String(maxEntries)}.`
    )
  }
  return { max_entries: maxEntries }
}

function resolveSchemaConfig(config?: SchemaConfig): ResolvedSchemaConfig {
  return {
    base_path: config?.base_path ?? './schemas',
    folders: {
      content_types: config?.folders?.content_types ?? 'content-types',
      paragraph_types: config?.folders?.paragraph_types ?? 'paragraph-types',
      taxonomy_types: config?.folders?.taxonomy_types ?? 'taxonomy-types',
      enum_types: config?.folders?.enum_types ?? 'enum-types',
    },
  }
}

function resolveMigrationsConfig(
  config?: MigrationsConfig,
  db?: DbAdapter
): ResolvedMigrationsConfig | null {
  if (db?.type === 'mongodb') return null
  return {
    table: config?.table ?? '__manguito_migrations',
    folder: config?.folder ?? './migrations',
  }
}
