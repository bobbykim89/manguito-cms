import { sql } from 'drizzle-orm'
import { buildSchemaRegistry } from '@bobbykim/manguito-cms-core'
import type {
  JunctionTable,
  ParsedContentType,
  ParsedField,
  ProgrammaticFieldDefinition,
  SchemaRegistry,
} from '@bobbykim/manguito-cms-core'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { testParsedSchema } from '@bobbykim/manguito-cms-test-utils'
import { createMediaRepository } from '../../repositories/media'
import { createLocalAdapter } from '../../storage/adapters/local'
import { createJunctionTables, parseOrThrow, tableSql } from '../../__tests__/relation-cardinality.fixture'

// A registry with every relation kind the OpenAPI documents describe, built
// through core's real parser (PLAN-QUALITY rule 4):
//
//   post   (content)   image, a one-to-one and a one-to-many paragraph, a
//                      one-to-one and a many-to-many reference to the tag, and
//                      two programmatic fields (one on lists, one not)
//   about  (singleton)
//   tag    (taxonomy)  a media field, a REQUIRED paragraph and a REQUIRED
//                      many-to-many field: an included tag is a stored row,
//                      which carries neither, so a document that calls them
//                      required on included rows fails against the real API
//   link, card         paragraphs; card nests a link (ADR core/0005)
//
// Every name, table and base path derives from the prefix, so suites never
// collide.

export type OpenApiFixture = {
  registry: SchemaRegistry
  resolvers: Map<string, ProgrammaticFieldDefinition>
  basePath: string
  singletonBasePath: string
  names: { post: string; about: string; tag: string; link: string; card: string }
  tables: { post: string; about: string; tag: string; link: string; card: string }
  /** Every seeded media row's url starts with this, so cleanup can find them. */
  mediaUrlPrefix: string
}

export type SeededIds = {
  media: string
  tagA: string
  tagB: string
  post: string
  postSlug: string
}

export function makeOpenApiFixture(prefix: string): OpenApiFixture {
  const names = {
    post: `content--${prefix}_post`,
    about: `content--${prefix}_about`,
    tag: `taxonomy--${prefix}_tag`,
    link: `paragraph--${prefix}_link`,
    card: `paragraph--${prefix}_card`,
  }
  const basePath = `${prefix}-posts`
  const singletonBasePath = `${prefix}-about`
  const registry = buildSchemaRegistry(
    [
      parseOrThrow(
        {
          name: names.tag,
          label: 'Tag',
          type: 'taxonomy-type',
          fields: [
            { name: 'name', label: 'Name', type: 'text/plain', required: true },
            { name: 'tag_image', label: 'Tag image', type: 'image', required: false },
            { name: 'tag_link', label: 'Tag link', type: 'paragraph', ref: names.link, rel: 'one-to-one', required: true },
            { name: 'related_tags', label: 'Related', type: 'reference', target: names.tag, rel: 'many-to-many', required: true },
          ],
        },
        'taxonomy-type'
      ),
      parseOrThrow(
        { name: names.link, label: 'Link', type: 'paragraph-type', fields: [{ name: 'url', label: 'URL', type: 'text/plain', required: true }] },
        'paragraph-type'
      ),
      parseOrThrow(
        {
          name: names.card,
          label: 'Card',
          type: 'paragraph-type',
          fields: [
            { name: 'heading', label: 'Heading', type: 'text/plain', required: true },
            { name: 'card_image', label: 'Card image', type: 'image', required: false },
            { name: 'card_tag', label: 'Card tag', type: 'reference', target: names.tag, rel: 'one-to-one', required: true },
            { name: 'card_link', label: 'Card link', type: 'paragraph', ref: names.link, rel: 'one-to-one', required: false },
          ],
        },
        'paragraph-type'
      ),
      parseOrThrow(
        {
          name: names.post,
          label: 'Post',
          type: 'content-type',
          default_base_path: basePath,
          only_one: false,
          fields: [
            {
              tab: {
                name: 'main',
                label: 'Main',
                fields: [
                  { name: 'title', label: 'Title', type: 'text/plain', required: true },
                  { name: 'score', label: 'Score', type: 'float', required: false },
                  { name: 'published_on', label: 'Published on', type: 'date', required: false },
                  { name: 'image', label: 'Image', type: 'image', required: false },
                  { name: 'link', label: 'Link', type: 'paragraph', ref: names.link, rel: 'one-to-one', required: false },
                  { name: 'cards', label: 'Cards', type: 'paragraph', ref: names.card, rel: 'one-to-many', required: true },
                  { name: 'owner', label: 'Owner', type: 'reference', target: names.tag, rel: 'one-to-one', required: true },
                  { name: 'tags', label: 'Tags', type: 'reference', target: names.tag, rel: 'many-to-many', required: false },
                  { name: 'reading_time', label: 'Reading time', type: 'programmatic' },
                  { name: 'item_only', label: 'Item only', type: 'programmatic' },
                ],
              },
            },
          ],
        },
        'content-type'
      ),
      parseOrThrow(
        {
          name: names.about,
          label: 'About',
          type: 'content-type',
          default_base_path: singletonBasePath,
          only_one: true,
          fields: [{ tab: { name: 'main', label: 'Main', fields: [{ name: 'body', label: 'Body', type: 'text/plain', required: true }] } }],
        },
        'content-type'
      ),
    ],
    { base_paths: [] },
    testParsedSchema.roles
  )

  // Written the way a project's resolver module is: keyed `${schema}::${field}`.
  const resolvers = new Map<string, ProgrammaticFieldDefinition>([
    [
      `${names.post}::reading_time`,
      { schema: names.post, field: 'reading_time', on_list: true, resolve: () => 4, __manguito_programmatic: true },
    ],
    [
      `${names.post}::item_only`,
      { schema: names.post, field: 'item_only', on_list: false, resolve: () => 'only on items', __manguito_programmatic: true },
    ],
  ])

  return {
    registry,
    resolvers,
    basePath,
    singletonBasePath,
    names,
    tables: {
      post: registry.content_types[names.post]!.db.table_name,
      about: registry.content_types[names.about]!.db.table_name,
      tag: registry.taxonomy_types[names.tag]!.db.table_name,
      link: registry.paragraph_types[names.link]!.db.table_name,
      card: registry.paragraph_types[names.card]!.db.table_name,
    },
    mediaUrlPrefix: `/uploads/${prefix}-`,
  }
}

// A registry of one content type with a live title and two tombstoned fields:
// a scalar, and a one-to-one reference to the type itself, so a removed
// relation could leak into the `include` parameter too. The tombstones' names
// are unusual enough that no other text in a document contains them.
export function makeTombstoneFixture(prefix: string): {
  registry: SchemaRegistry
  type: ParsedContentType
  removed: readonly string[]
} {
  const name = `content--${prefix}_tomb`
  const parsed = parseOrThrow(
    {
      name, label: 'Tombstones', type: 'content-type', default_base_path: `${prefix}-tombs`, only_one: false,
      fields: [{ tab: { name: 'main', label: 'Main', fields: [
        { name: 'title', label: 'Title', type: 'text/plain', required: false },
        { name: 'retired_score', label: 'Score', type: 'integer', required: false, removed: true },
        { name: 'retired_link', label: 'Link', type: 'reference', target: name, rel: 'one-to-one', required: false, removed: true },
      ] } }],
    },
    'content-type'
  )
  const registry = buildSchemaRegistry([parsed], { base_paths: [] }, testParsedSchema.roles)
  return { registry, type: registry.content_types[name]!, removed: ['retired_score', 'retired_link'] }
}

export async function dropOpenApiTables(db: DrizzlePostgresInstance, fx: OpenApiFixture): Promise<void> {
  const owners = [fx.registry.content_types[fx.names.post]!, fx.registry.taxonomy_types[fx.names.tag]!]
  const junctions = owners.flatMap((o) => o.db.junction_tables.map((j) => j.table_name))
  for (const t of [...junctions, fx.tables.post, fx.tables.about, fx.tables.card, fx.tables.link, fx.tables.tag]) {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS "${t}" CASCADE`))
  }
  await db.execute(sql`DELETE FROM base_paths WHERE path IN (${fx.basePath}, ${fx.singletonBasePath})`)
  await db.execute(sql`DELETE FROM media WHERE url LIKE ${`${fx.mediaUrlPrefix}%`}`)
}

export async function createOpenApiTables(db: DrizzlePostgresInstance, fx: OpenApiFixture): Promise<void> {
  await dropOpenApiTables(db, fx)
  const { registry: r, names: n, tables: t } = fx
  const types = [
    [r.taxonomy_types[n.tag]!, t.tag],
    [r.content_types[n.post]!, t.post],
    [r.content_types[n.about]!, t.about],
    [r.paragraph_types[n.link]!, t.link],
    [r.paragraph_types[n.card]!, t.card],
  ] as const
  for (const [type, table] of types) {
    await db.execute(sql.raw(tableSql(table, type.system_fields, type.fields)))
  }
  await createJunctionTables(db, r.content_types[n.post]!, t.post)
  await createJunctionTables(db, r.taxonomy_types[n.tag]!, t.tag)
  for (const path of [fx.basePath, fx.singletonBasePath]) {
    await db.execute(sql`INSERT INTO base_paths (name, path) VALUES (${path}, ${path}) ON CONFLICT (path) DO NOTHING`)
  }
}

async function insertRow(db: DrizzlePostgresInstance, table: string, data: Record<string, unknown>): Promise<string> {
  const cols = sql.join(Object.keys(data).map((k) => sql.raw(`"${k}"`)), sql`, `)
  const vals = sql.join(Object.values(data).map((v) => sql`${v}`), sql`, `)
  const res = await db.execute(sql`INSERT INTO ${sql.raw(`"${table}"`)} (${cols}) VALUES (${vals}) RETURNING id`)
  return (res.rows[0] as { id: string }).id
}

async function basePathId(db: DrizzlePostgresInstance, path: string): Promise<string> {
  const res = await db.execute(sql`SELECT id FROM base_paths WHERE path = ${path}`)
  return (res.rows[0] as { id: string }).id
}

// Links `left` to each of `rights` through the named many-to-many field's own
// link table, writing positions only when that table keeps them.
async function linkRows(
  db: DrizzlePostgresInstance,
  owner: { fields: ParsedField[] },
  field: string,
  left: string,
  rights: string[]
): Promise<void> {
  const j: JunctionTable | undefined = owner.fields.find((f) => f.name === field)?.db_column?.junction
  if (!j) throw new Error(`fixture: '${field}' is not a many-to-many field`)
  const table = sql.raw(`"${j.table_name}"`)
  const l = sql.raw(`"${j.left_column}"`)
  const r = sql.raw(`"${j.right_column}"`)
  for (const [order, right] of rights.entries()) {
    await db.execute(
      j.order_column
        ? sql`INSERT INTO ${table} (${l}, ${r}, "order") VALUES (${left}, ${right}, ${order})`
        : sql`INSERT INTO ${table} (${l}, ${r}) VALUES (${left}, ${right})`
    )
  }
}

// Every field filled, every row published, one media row.
export async function seedOpenApiRows(db: DrizzlePostgresInstance, fx: OpenApiFixture): Promise<SeededIds> {
  const { names: n, tables: t } = fx
  const media = await createMediaRepository(db, fx.registry, createLocalAdapter()).create({
    type: 'image',
    url: `${fx.mediaUrlPrefix}photo.png`,
    mime_type: 'image/png',
    alt: 'A photo',
    file_size: 1024,
    width: 640,
    height: 480,
  })

  const paragraph = (table: string, parent: [id: string, table: string, field: string], values: Record<string, unknown>) =>
    insertRow(db, table, { parent_id: parent[0], parent_type: parent[1], parent_field: parent[2], order: 0, ...values })

  const tagA = await insertRow(db, t.tag, { name: 'tag-a', tag_image: media.id, published: true })
  const tagB = await insertRow(db, t.tag, { name: 'tag-b', tag_image: media.id, published: true })
  await paragraph(t.link, [tagA, t.tag, 'tag_link'], { url: 'https://a.test' })
  await paragraph(t.link, [tagB, t.tag, 'tag_link'], { url: 'https://b.test' })
  const tag = fx.registry.taxonomy_types[n.tag]!
  await linkRows(db, tag, 'related_tags', tagA, [tagB])
  await linkRows(db, tag, 'related_tags', tagB, [tagA])

  const postSlug = 'filled'
  const post = await insertRow(db, t.post, {
    slug: postSlug,
    base_path_id: await basePathId(db, fx.basePath),
    published: true,
    title: 'Filled',
    score: 4.5,
    published_on: new Date('2026-01-02T03:04:05.000Z'),
    image: media.id,
    owner: tagA,
  })
  await paragraph(t.link, [post, t.post, 'link'], { url: 'https://post.test' })
  const card = await paragraph(t.card, [post, t.post, 'cards'], { heading: 'Card', card_image: media.id, card_tag: tagB })
  await paragraph(t.link, [card, t.card, 'card_link'], { url: 'https://card.test' })
  await linkRows(db, fx.registry.content_types[n.post]!, 'tags', post, [tagA, tagB])

  await insertRow(db, t.about, {
    slug: n.about,
    base_path_id: await basePathId(db, fx.singletonBasePath),
    published: true,
    body: 'About us',
  })

  return { media: media.id, tagA, tagB, post, postSlug }
}
