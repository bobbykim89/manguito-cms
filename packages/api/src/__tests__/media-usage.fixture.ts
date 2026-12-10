import { buildSchemaRegistry } from '@bobbykim/manguito-cms-core'
import type { SchemaRegistry } from '@bobbykim/manguito-cms-core'
import { testParsedSchema } from '@bobbykim/manguito-cms-test-utils'
import { parseOrThrow } from './relation-cardinality.fixture'

// A registry with media at every depth, built through core's real parser:
//   page  — top-level `photo`; paragraph fields `cards` and `extras`, both of
//           the card type (one table, two parent fields)
//   card  — `card_image`; paragraph field `inner` of the inner type
//   inner — `inner_file`
//   tag   — taxonomy with top-level `icon`
export type MediaUsageFixture = {
  registry: SchemaRegistry
  basePath: string
  names: { page: string; card: string; inner: string; tag: string }
  tables: { page: string; card: string; inner: string; tag: string }
}

export function makeMediaUsageFixture(prefix: string): MediaUsageFixture {
  const names = {
    page: `content--${prefix}_page`,
    card: `paragraph--${prefix}_card`,
    inner: `paragraph--${prefix}_inner`,
    tag: `taxonomy--${prefix}_tag`,
  }
  const basePath = `${prefix}-pages`
  const registry = buildSchemaRegistry(
    [
      parseOrThrow(
        {
          name: names.inner,
          label: 'Inner',
          type: 'paragraph-type',
          fields: [{ name: 'inner_file', label: 'Inner file', type: 'file', required: false }],
        },
        'paragraph-type'
      ),
      parseOrThrow(
        {
          name: names.card,
          label: 'Card',
          type: 'paragraph-type',
          fields: [
            { name: 'card_image', label: 'Card image', type: 'image', required: false },
            { name: 'inner', label: 'Inner', type: 'paragraph', ref: names.inner, rel: 'one-to-many', required: false },
          ],
        },
        'paragraph-type'
      ),
      parseOrThrow(
        {
          name: names.page,
          label: 'Page',
          type: 'content-type',
          default_base_path: basePath,
          only_one: false,
          fields: [
            {
              tab: {
                name: 'main',
                label: 'Main',
                fields: [
                  { name: 'title', label: 'Title', type: 'text/plain', required: false },
                  { name: 'photo', label: 'Photo', type: 'image', required: false },
                  { name: 'cards', label: 'Cards', type: 'paragraph', ref: names.card, rel: 'one-to-many', required: false },
                  { name: 'extras', label: 'Extras', type: 'paragraph', ref: names.card, rel: 'one-to-many', required: false },
                ],
              },
            },
          ],
        },
        'content-type'
      ),
      parseOrThrow(
        {
          name: names.tag,
          label: 'Tag',
          type: 'taxonomy-type',
          fields: [
            { name: 'name', label: 'Name', type: 'text/plain', required: false },
            { name: 'icon', label: 'Icon', type: 'image', required: false },
          ],
        },
        'taxonomy-type'
      ),
    ],
    { base_paths: [] },
    testParsedSchema.roles
  )
  return {
    registry,
    basePath,
    names,
    tables: {
      page: registry.content_types[names.page]!.db.table_name,
      card: registry.paragraph_types[names.card]!.db.table_name,
      inner: registry.paragraph_types[names.inner]!.db.table_name,
      tag: registry.taxonomy_types[names.tag]!.db.table_name,
    },
  }
}
