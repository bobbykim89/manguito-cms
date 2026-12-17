import { createYoga, isAsyncIterable, maskError, type Plugin } from 'graphql-yoga'
import type { Handler } from 'hono'
import type { SchemaRegistry, ContentRepository, VersionProjection, StorageAdapter } from '@bobbykim/manguito-cms-core'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import type { ProgrammaticResolver } from '../programmatic/resolve.js'
import { createCurrentFieldKeyMaps, type FieldKeyMap } from '../field-keys.js'
import type { GraphQLContext } from './context.js'
import { buildGraphQLSchema } from './schema.js'
import { buildVersionView, type VersionView } from './version-view.js'
import { createRelationLoaders } from './dataloaders.js'
import { createMediaUrlResolver } from '../media-url.js'
import { createProgrammaticState } from './programmatic-loaders.js'
import { buildArmorPlugin, introspectionPlugin } from './security.js'

export type ResolvedGraphQLOptions = {
  enabled: boolean
  maxDepth: number
  maxComplexity: number
  graphiql: boolean
  introspection: boolean
}

// Yoga decides whether an error is safe to show a client with
// `error instanceof GraphQLError`. That check is realm-sensitive: GraphQL Armor
// is CJS and throws a GraphQLError built from graphql's CJS entry, while Yoga is
// ESM and compares against the class from graphql's ESM entry. Same version, two
// classes — so `instanceof` fails and a depth/complexity rejection, which is the
// client's own query being too large, was masked as
// `INTERNAL_SERVER_ERROR: Unexpected error.` and logged server-side as a fault.
//
// Identify by name instead (what envelop's own masking does), walking the
// originalError chain the same way. A GraphQLError with no originalError was
// constructed deliberately by a validation rule or by us and carries no internals;
// anything else — a resolver throwing, a driver error — still goes to Yoga's
// masking untouched, dev-mode originalError detail included.
function isClientSafeGraphQLError(error: unknown): boolean {
  let current = error as { name?: string; originalError?: unknown } | null | undefined
  while (current != null && typeof current === 'object' && current.name === 'GraphQLError') {
    if (current.originalError == null) return true
    current = current.originalError as typeof current
  }
  return false
}

// Adds the request's programmatic warnings (a list field without on_list) to
// `extensions.warnings`, not `errors`: the data is still valid, and clients that
// treat any error as a failure keep working. A streamed (async-iterable) result
// has no single payload to extend, so it is left alone.
function programmaticWarningsPlugin(): Plugin<GraphQLContext> {
  return {
    onExecute({ args }) {
      return {
        onExecuteDone({ result, setResult }) {
          const warnings = args.contextValue.programmatic.warnings()
          if (warnings.length === 0 || isAsyncIterable(result)) return
          setResult({ ...result, extensions: { ...result.extensions, warnings } })
        },
      }
    },
  }
}

export function createGraphQLHandler(
  registry: SchemaRegistry,
  repos: Record<string, ContentRepository<unknown>>,
  fieldKeyMaps: Record<string, FieldKeyMap>,
  resolver: ProgrammaticResolver,
  db: DrizzlePostgresInstance,
  // Media addresses are built from the same adapter the REST routes use, so
  // GraphQL and REST agree (docs/adr/api/0016).
  storage: StorageAdapter,
  options: ResolvedGraphQLOptions,
  // The view is built HERE, not in app.ts: the `.` entry must keep no static
  // import of anything under graphql/ (ADR api/0006), so app.ts passes the
  // plain projection data it already imports as types from core.
  versioning: {
    endpoint?: string
    projection?: VersionProjection
    currentProjection?: VersionProjection
    currentVersion?: string
  } = {}
): Handler {
  let view: VersionView | undefined
  if (versioning.projection !== undefined) {
    if (versioning.currentVersion === undefined) {
      throw new Error(
        'createGraphQLHandler: currentVersion is required when a projection is supplied — ' +
          'deprecation reasons name it, and an empty one ships "Removed in ." into published SDL.'
      )
    }
    view = buildVersionView({
      registry,
      projection: versioning.projection,
      currentProjection: versioning.currentProjection,
      currentVersion: versioning.currentVersion,
    })
  }
  // Current's field-key maps, built here from the registry, never taken from
  // the caller: a programmatic resolver reads its record in current's labels
  // on every version, and `fieldKeyMaps` is the served version's own (#165).
  const schema = buildGraphQLSchema(registry, fieldKeyMaps, view, createCurrentFieldKeyMaps(registry), resolver.definition)
  const { plugins } = buildArmorPlugin({
    maxDepth: options.maxDepth,
    maxComplexity: options.maxComplexity,
  })

  const mediaUrls = createMediaUrlResolver(storage)
  const yoga = createYoga<Record<string, never>, GraphQLContext>({
    schema,
    graphqlEndpoint: versioning.endpoint ?? '/graphql',
    graphiql: options.graphiql,
    landingPage: false,
    maskedErrors: {
      maskError: (error, message, isDev) =>
        isClientSafeGraphQLError(error) ? (error as Error) : maskError(error, message, isDev),
    },
    // buildArmorPlugin's return type is `unknown[]` (see security.ts) since Armor's
    // plugin shapes aren't part of its public typings; Yoga's `plugins` option only
    // accepts its own `Plugin` type, so the cast bridges the two.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    plugins: [...(plugins as any[]), introspectionPlugin(options.introspection), programmaticWarningsPlugin()],
    context: (): GraphQLContext => ({
      db,
      registry,
      repos,
      resolver,
      loaders: createRelationLoaders(db, registry, mediaUrls),
      programmatic: createProgrammaticState(resolver),
    }),
  })

  return (c) => yoga.fetch(c.req.raw, {})
}
