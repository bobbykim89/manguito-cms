// Compiled by core's typecheck (`tsc -p type-tests/augmented`), never run.
// Each `@ts-expect-error` fails the build if its error goes away.
import { expectTypeOf } from 'vitest'
import { programmaticField, z } from '../../src/index'
import type { MediaValue } from '../../src/index'

// ctx.get is keyed and typed by the schema's record.
programmaticField({ schema: 'content--post', field: 'calc' }, (ctx) => {
  expectTypeOf(ctx.get('title')).toEqualTypeOf<string>()
  expectTypeOf(ctx.get('summary')).toEqualTypeOf<string | null>()
  expectTypeOf(ctx.get('hero')).toEqualTypeOf<MediaValue | null>()
  expectTypeOf(ctx.record.title).toEqualTypeOf<string>()
  // @ts-expect-error not a field of content--post
  ctx.get('titel')
  return null
})

// @ts-expect-error not a schema
programmaticField({ schema: 'content--nope', field: 'calc' }, () => null)
// @ts-expect-error title is not a programmatic field
programmaticField({ schema: 'content--post', field: 'title' }, () => null)
// @ts-expect-error count is taxonomy--tag's programmatic field, not content--post's
programmaticField({ schema: 'content--post', field: 'count' }, () => null)
programmaticField({ schema: 'taxonomy--tag', field: 'count' }, () => null)
// @ts-expect-error taxonomy--plain has no programmatic fields
programmaticField({ schema: 'taxonomy--plain', field: 'calc' }, () => null)

// batch: fetch gets the typed records, map's ctx is typed like the resolver's.
programmaticField({
  schema: 'content--post',
  field: 'ext',
  batch: {
    fetch: (records) => {
      expectTypeOf(records[0]!['price']).toEqualTypeOf<string>()
      return []
    },
    match: { field: 'slug', key: 'slug' },
    map: (_upstream, ctx) => {
      expectTypeOf(ctx.get('kind')).toEqualTypeOf<'a' | 'b'>()
      return null
    },
  },
})

// batch.match.field is the schema's matchable fields.
const fetch = () => []
// @ts-expect-error summary is not in the fixture's matchable
programmaticField({ schema: 'content--post', field: 'ext', batch: { fetch, match: { field: 'summary', key: 'k' } } })
// @ts-expect-error slug is not a field of taxonomy--tag
programmaticField({ schema: 'taxonomy--tag', field: 'count', batch: { fetch, match: { field: 'slug', key: 'k' } } })

// returns still types the resolver's return.
const returns = z.object({ n: z.number() })
programmaticField({ schema: 'content--post', field: 'calc', returns }, (ctx) => {
  expectTypeOf(ctx.get('price')).toEqualTypeOf<string>()
  return { n: 1 }
})
// @ts-expect-error resolver return does not match returns
programmaticField({ schema: 'content--post', field: 'calc', returns }, (ctx) => ctx.get('price'))
