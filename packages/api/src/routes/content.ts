import type { Hono, Handler, MiddlewareHandler } from 'hono'
import type {
  SchemaRegistry,
  ContentRepository,
} from '@bobbykim/manguito-cms-core'
import type { ProgrammaticResolver } from '../programmatic/resolve.js'
import type { Projectors } from '../projector.js'
import { projectRow } from '../projector.js'
import type { VersionedPaths } from '../paths.js'
import { createPublicQueryParser } from './public-query.js'
import { requireUuidParam } from '../middleware/uuid-param.js'

export type ContentRepos = Record<string, ContentRepository<unknown>>

// The programmatic values a resolver set, by field name. Presence, not
// `!== undefined`: resolveList sets only on_list fields, and a field it skipped
// must stay absent rather than become a present undefined. Own keys only: a
// skipped field named `constructor` must not pick up Object.prototype's.
export function pickProgrammatic(
  resolved: Record<string, unknown>,
  names: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const name of names) if (Object.hasOwn(resolved, name)) out[name] = resolved[name]
  return out
}

// ─── Response projection order ────────────────────────────────────────────────
//
// Every read response is projected from the raw row exactly once, with the served
// version's projectors (storage keys → labels). A programmatic resolver reads a
// second, independent projection of the same raw row, made with CURRENT's
// projectors — not the served version's:
//   - a programmatic resolver reads its record through `ctx.get(fieldName)`,
//     documented (docs/programmatic-fields.md) as the schema field name — the
//     LABEL — and since `ctx.get(fieldName)` takes the field's CURRENT name on
//     every version, the record handed to the resolver must be projected with
//     CURRENT's projectors, not the served version's;
//   - only the resolver's programmatic keys cross from that second projection
//     into the response, and because those keys are fields' names rather than
//     columns, they read the same on every version — so merging them into the
//     response projected for the served version is safe.
// Relations are resolved inside the repository, upstream of both projections, so
// each one lands strictly after relation resolution.

function isPublished(item: unknown): boolean {
  return (item as Record<string, unknown>)['published'] === true
}

export function registerPublicContentRoutes(
  app: Hono,
  registry: SchemaRegistry,
  repos: ContentRepos,
  projectors: Projectors,
  paths: VersionedPaths,
  listRateLimit?: MiddlewareHandler,
  resolver?: ProgrammaticResolver,
  // Current's projectors, for the record a programmatic resolver reads. Omitted
  // when the routes being registered ARE current's, which is the default.
  resolverProjectors?: Projectors
): void {
  // A programmatic resolver is written once, against the schema as it is now,
  // so on every version it reads a record in CURRENT's labels. The response
  // still speaks the served version's labels. Only the resolver's computed
  // values are merged across, and programmatic fields are never versioned, so
  // their names are the same in both. (A computed field that reuses a live
  // version's field name is an authoring mistake; see the 2f spec's Residuals.)
  const forResolver = resolverProjectors ?? projectors

  async function respondItem(
    row: Record<string, unknown>,
    typeName: string,
    programmatic: readonly string[]
  ): Promise<Record<string, unknown>> {
    const data = projectRow(row, typeName, projectors)
    if (!resolver?.hasSchema(typeName)) return data
    const resolved = await resolver.resolveItem(typeName, projectRow(row, typeName, forResolver))
    return { ...data, ...pickProgrammatic(resolved, programmatic) }
  }

  async function respondList(
    rows: Record<string, unknown>[],
    typeName: string,
    programmatic: readonly string[]
  ): Promise<Record<string, unknown>[]> {
    const data = rows.map((row) => projectRow(row, typeName, projectors))
    if (!resolver?.hasSchema(typeName)) return data
    const resolved = await resolver.resolveList(
      typeName,
      rows.map((row) => projectRow(row, typeName, forResolver))
    )
    return data.map((d, i) => ({ ...d, ...pickProgrammatic(resolved[i]!, programmatic) }))
  }

  // ── Meta-endpoints: list available schema types ───────────────────────────
  // Registered before the dynamic per-type routes to avoid path conflicts.

  function registerListRoute(path: string, handler: Handler): void {
    if (listRateLimit) {
      app.get(path, listRateLimit, handler)
    } else {
      app.get(path, handler)
    }
  }

  registerListRoute(paths.collection('content'), (c) => {
    const data = Object.values(registry.content_types).map((ct) => ({
      name: ct.name,
      label: ct.label,
      only_one: ct.only_one,
    }))
    return c.json({ ok: true, data })
  })

  registerListRoute(paths.collection('taxonomy'), (c) => {
    const data = Object.values(registry.taxonomy_types).map((tt) => ({
      name: tt.name,
      label: tt.label,
    }))
    return c.json({ ok: true, data })
  })

  // ── Per-type content routes ───────────────────────────────────────────────

  for (const [typeName, contentType] of Object.entries(registry.content_types)) {
    const basePath = contentType.default_base_path
    const repo = repos[typeName]
    if (!repo) continue

    // This version's own field-key map. `projectors` is built per version by
    // the caller (versions.ts/app.ts), so this is what lets the boundary
    // below speak THIS version's labels rather than current's.
    const fieldKeys = projectors[typeName]!.map

    const programmatic = contentType.fields
      .filter((f) => f.field_type === 'programmatic')
      .map((f) => f.name)

    const query = createPublicQueryParser(contentType, fieldKeys)

    if (contentType.only_one) {
      app.get(paths.collection(basePath), async (c) => {
        const result = await repo.findMany({ published_only: true, page: 1, per_page: 1 })
        if (result.data.length === 0) {
          return c.json(
            { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } },
            404
          )
        }
        // Outbound boundary (see "Response projection order" above).
        const data = await respondItem(
          result.data[0] as Record<string, unknown>,
          typeName,
          programmatic
        )
        return c.json({ ok: true, data })
      })
    } else {
      registerListRoute(paths.collection(basePath), async (c) => {
        // Inbound boundary: query params speak labels; filters query storage keys.
        const parsed = query.list(c.req.url)
        if (!parsed.ok) return c.json({ ok: false, error: parsed.error }, 400)

        const result = await repo.findMany({
          published_only: true,
          ...parsed.value,
          // A narrow lie: core types sort_by as the label union, but this is
          // the mapped storage column, which the repository re-validates
          // against sortableColumns.
          sort_by: parsed.value.sort_by as 'title' | 'created_at' | 'updated_at',
        })

        // Outbound boundary (see "Response projection order" above).
        const data = await respondList(result.data as Record<string, unknown>[], typeName, programmatic)
        return c.json({ ...result, data })
      })

      app.get(paths.item(basePath), async (c) => {
        // paths.item() always appends a literal ':slug' segment, but its return
        // type is the widened `string` from PublicPaths — not a template literal
        // type — so Hono can no longer statically prove the param is present.
        const slug = c.req.param('slug')!

        const include = query.include(c.req.url)
        if (!include.ok) return c.json({ ok: false, error: include.error }, 400)

        const item = await repo.findBySlug(slug, include.value)

        if (!item || !isPublished(item)) {
          return c.json(
            {
              ok: false,
              error: { code: 'SLUG_NOT_FOUND', message: `No item found with slug '${slug}'` },
            },
            404
          )
        }

        // Outbound boundary (see "Response projection order" above).
        const data = await respondItem(item as Record<string, unknown>, typeName, programmatic)
        return c.json({ ok: true, data })
      })
    }
  }

  for (const [typeName, taxonomyType] of Object.entries(registry.taxonomy_types)) {
    const repo = repos[typeName]
    if (!repo) continue

    const programmatic = taxonomyType.fields
      .filter((f) => f.field_type === 'programmatic')
      .map((f) => f.name)

    // This version's own field-key map, as for content types above.
    const query = createPublicQueryParser(taxonomyType, projectors[typeName]!.map)

    registerListRoute(paths.taxonomyCollection(typeName), async (c) => {
      const parsed = query.list(c.req.url)
      if (!parsed.ok) return c.json({ ok: false, error: parsed.error }, 400)

      const result = await repo.findMany({
        published_only: true,
        ...parsed.value,
        sort_by: parsed.value.sort_by as 'title' | 'created_at' | 'updated_at',
      })

      // Outbound boundary (see "Response projection order" above).
      const data = await respondList(result.data as Record<string, unknown>[], typeName, programmatic)
      return c.json({ ...result, data })
    })

    app.get(paths.taxonomyItem(typeName), requireUuidParam('Taxonomy term not found'), async (c) => {
      // See the ':slug' comment above — same widened-string-return caveat applies.
      const id = c.req.param('id')!
      const include = query.include(c.req.url)
      if (!include.ok) return c.json({ ok: false, error: include.error }, 400)

      const item = await repo.findOne(id, include.value)

      if (!item || !isPublished(item)) {
        return c.json(
          {
            ok: false,
            error: { code: 'NOT_FOUND', message: 'Taxonomy term not found' },
          },
          404
        )
      }

      // Outbound boundary (see "Response projection order" above).
      const data = await respondItem(item as Record<string, unknown>, typeName, programmatic)
      return c.json({ ok: true, data })
    })
  }
}
