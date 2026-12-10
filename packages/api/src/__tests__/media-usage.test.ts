import { describe, it, expect } from 'vitest'
import { buildSchemaRegistry } from '@bobbykim/manguito-cms-core'
import type { SchemaRegistry } from '@bobbykim/manguito-cms-core'
import { testParsedSchema } from '@bobbykim/manguito-cms-test-utils'
import { mediaReferencePaths } from '../media-usage'
import { makeMediaUsageFixture } from './media-usage.fixture'
import { parseOrThrow } from './relation-cardinality.fixture'

const fx = makeMediaUsageFixture('mu')
const t = fx.tables

describe('mediaReferencePaths', () => {
  it('lists a top-level media column with no hops', () => {
    expect(mediaReferencePaths(fx.registry)).toContainEqual({ ownerTable: t.page, hops: [], mediaColumn: 'photo', nullable: true })
  })

  it('lists each paragraph field of a shared paragraph type as its own path', () => {
    // MUTATION: key paths by paragraph table. Only one of the two would be listed.
    const paths = mediaReferencePaths(fx.registry)
    expect(paths).toContainEqual({ ownerTable: t.page, hops: [{ table: t.card, parentField: 'cards' }], mediaColumn: 'card_image', nullable: true })
    expect(paths).toContainEqual({ ownerTable: t.page, hops: [{ table: t.card, parentField: 'extras' }], mediaColumn: 'card_image', nullable: true })
  })

  it('walks nested paragraphs innermost first', () => {
    // MUTATION: stop at one paragraph level, or list hops outermost first.
    expect(mediaReferencePaths(fx.registry)).toContainEqual({
      ownerTable: t.page,
      hops: [{ table: t.inner, parentField: 'inner' }, { table: t.card, parentField: 'cards' }],
      mediaColumn: 'inner_file',
      nullable: true,
    })
  })

  it('includes taxonomy owners', () => {
    expect(mediaReferencePaths(fx.registry)).toContainEqual({ ownerTable: t.tag, hops: [], mediaColumn: 'icon', nullable: true })
  })

  it('lists every path exactly once', () => {
    // photo, card_image under cards and extras, inner_file under each, icon.
    expect(mediaReferencePaths(fx.registry)).toHaveLength(6)
  })

  it('includes a tombstoned media field', () => {
    // MUTATION: skip fields with `removed: true`. A tombstone keeps its column,
    // and older versions still serve it; that is the only invariant modelled
    // by setting the flag on the parsed field here.
    const tomb = makeMediaUsageFixture('mutomb')
    const photo = tomb.registry.content_types[tomb.names.page]!.fields.find((f) => f.name === 'photo')!
    photo.removed = true
    expect(mediaReferencePaths(tomb.registry)).toContainEqual({ ownerTable: tomb.tables.page, hops: [], mediaColumn: 'photo', nullable: true })
  })

  it('marks a required media column as not nullable', () => {
    // MUTATION: read nullability from anything but the column. Deleting media
    // would then try to clear a NOT NULL column instead of removing the row.
    const required: SchemaRegistry = buildSchemaRegistry(
      [
        parseOrThrow(
          { name: 'taxonomy--mureq_tag', label: 'Tag', type: 'taxonomy-type', fields: [{ name: 'icon', label: 'Icon', type: 'image', required: true }] },
          'taxonomy-type'
        ),
      ],
      { base_paths: [] },
      testParsedSchema.roles
    )
    expect(mediaReferencePaths(required)).toEqual([{ ownerTable: 'taxonomy_mureq_tag', hops: [], mediaColumn: 'icon', nullable: false }])
  })

  it('returns no paths for a registry without media fields', () => {
    const plain: SchemaRegistry = buildSchemaRegistry(
      [
        parseOrThrow(
          { name: 'taxonomy--muplain_tag', label: 'Tag', type: 'taxonomy-type', fields: [{ name: 'name', label: 'Name', type: 'text/plain', required: false }] },
          'taxonomy-type'
        ),
      ],
      { base_paths: [] },
      testParsedSchema.roles
    )
    expect(mediaReferencePaths(plain)).toEqual([])
  })
})
