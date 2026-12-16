import { sql } from 'drizzle-orm'
import type { Hono } from 'hono'
import type { ParsedField, SchemaRegistry } from '@bobbykim/manguito-cms-core'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { createAdminPaths, type AdminPaths } from '../../paths.js'

// A tombstone (`removed: true`) keeps its column alive for older live
// versions but must not be exposed by the CURRENT version — which is all
// this endpoint ever serves. The admin panel has no other path to schema
// data (packages/admin/src/stores/schema.ts's setFromApiSchema is the only
// consumer), so filtering here is what keeps a dead column out of every
// admin form and list view.
function liveFields(fields: ParsedField[]): ParsedField[] {
  return fields.filter((f) => f.removed !== true)
}

// ─── Register ─────────────────────────────────────────────────────────────────

export function registerSchemaRoute(
  app: Hono,
  registry: SchemaRegistry,
  db: DrizzlePostgresInstance,
  paths: AdminPaths = createAdminPaths(),
): void {

  // Full schema — used by the admin panel for form rendering, validation, and navigation.
  // Returns complete ParsedField objects (validation, ui_component) so the admin
  // forms can render inputs and run client-side validation without extra round-trips.
  app.get(paths.schema(), (c) => {
    const content_types = Object.values(registry.content_types).map((ct) => ({
      name: ct.name,
      label: ct.label,
      only_one: ct.only_one,
      ui: ct.ui,
      system_fields: ct.system_fields,
      fields: liveFields(ct.fields),
    }))

    const taxonomy_types = Object.values(registry.taxonomy_types).map((tt) => ({
      name: tt.name,
      label: tt.label,
      system_fields: tt.system_fields,
      fields: liveFields(tt.fields),
    }))

    const paragraph_types = Object.values(registry.paragraph_types).map((pt) => ({
      name: pt.name,
      label: pt.label,
      system_fields: pt.system_fields,
      fields: liveFields(pt.fields),
    }))

    const enum_types = Object.values(registry.enum_types).map((et) => ({
      name: et.name,
      label: et.label,
      values: et.values,
    }))

    return c.json({
      ok: true,
      data: { content_types, taxonomy_types, paragraph_types, enum_types },
    })
  })

  // Navigation meta-endpoints — list types with item counts for admin sidebar
  app.get(paths.contentIndex(), async (c) => {
    const data = await Promise.all(
      Object.values(registry.content_types).map(async (ct) => {
        const result = await db.execute(
          sql`SELECT COUNT(*)::int AS count FROM ${sql.raw(`"${ct.db.table_name}"`)}`
        )
        const count = Number((result.rows[0] as { count: string | number }).count)
        return { name: ct.name, label: ct.label, only_one: ct.only_one, count }
      })
    )
    return c.json({ ok: true, data })
  })

  app.get(paths.taxonomyIndex(), async (c) => {
    const data = await Promise.all(
      Object.values(registry.taxonomy_types).map(async (tt) => {
        const result = await db.execute(
          sql`SELECT COUNT(*)::int AS count FROM ${sql.raw(`"${tt.db.table_name}"`)}`
        )
        const count = Number((result.rows[0] as { count: string | number }).count)
        return { name: tt.name, label: tt.label, count }
      })
    )
    return c.json({ ok: true, data })
  })
}
