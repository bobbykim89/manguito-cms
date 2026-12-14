// Type-level check only (not *.test.ts, so Vitest skips it; `tsc --noEmit` runs it).
// If the generated src/manguito-env.d.ts stops augmenting the same copy of core
// that resolvers import, the @ts-expect-error lines below become unused and tsc fails.
import { expectTypeOf } from 'vitest'
import { programmaticField } from '@bobbykim/manguito-cms-core'

export const typedCtx = programmaticField(
  { schema: 'content--blog_post', field: 'blog_summary' },
  (ctx) => {
    // @ts-expect-error blog_titel is not a field of content--blog_post
    ctx.get('blog_titel')
    expectTypeOf(ctx.get('blog_title')).toEqualTypeOf<string>()
    return ctx.get('blog_title')
  },
)

export const unknownSchema = programmaticField(
  // @ts-expect-error content--no_such_type is not a schema
  { schema: 'content--no_such_type', field: 'x' },
  () => 'x',
)
