// @bobbykim/manguito-cms-db
// Drizzle ORM adapters, migrations, and schema codegen.

export { sql } from 'drizzle-orm'

export { createPostgresAdapter } from './adapters/postgres'
export type { PostgresAdapterOptions } from './adapters/postgres'
export type { DrizzlePostgresInstance } from './types'

export { generateSchemaFile } from './codegen/index'

export { ensureLinkConstraints, linkUniqueName } from './link-tables'

export { findConstraintNameCollisions } from './constraint-names'

export { seedSystemTables } from './seeder/index'
export type { SeedResult, SeederOptions } from './types'

export {
  runDevMigration,
  generateMigration,
  previewMigration,
  applyMigrations,
  getMigrationStatus,
  MIGRATION_NEEDS_TERMINAL,
  PUSH_NEEDS_TERMINAL,
  DRIZZLE_KIT_FAILED,
} from './migrations/index'

export { scanMigrationFiles, scanMigrationSql } from './migrations/scanner'
export type { ScanResult, DestructiveOperation } from './migrations/scanner'
