import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import type { SchemaRegistry, ContentRepository } from '@bobbykim/manguito-cms-core'
import type { ProgrammaticResolver } from '../programmatic/resolve.js'
import type { RelationLoaders } from './dataloaders.js'
import type { ProgrammaticState } from './programmatic-loaders.js'

export interface GraphQLContext {
  db: DrizzlePostgresInstance
  registry: SchemaRegistry
  repos: Record<string, ContentRepository<unknown>>
  resolver: ProgrammaticResolver
  loaders: RelationLoaders
  // Per-request programmatic state: single-root rows, built records, one
  // loader per (type, field), and the warnings the response carries.
  programmatic: ProgrammaticState
}
