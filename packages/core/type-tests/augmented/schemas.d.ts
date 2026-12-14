// What the CLI-generated manguito-env.d.ts does in a project: augment the
// core interface so programmaticField types ctx from the schemas. Kept out of
// core's own tsconfig so the main compilation sees the empty interface.
// A hand fixture testing the type mechanics: the generator's real media type is the `MediaValue | Omit<MediaValue, 'reference_count'>` union, covered by the cli compile test.
import type { MediaValue } from '../../src/index'

declare module '../../src/index' {
  interface ManguitoSchemas {
    'content--post': {
      record: {
        id: string
        slug: string
        title: string
        summary: string | null
        price: string
        hero: MediaValue | null
        kind: 'a' | 'b'
      }
      programmatic: 'calc' | 'ext'
      matchable: 'id' | 'slug' | 'title'
    }
    'taxonomy--tag': { record: { id: string; label: string }; programmatic: 'count'; matchable: 'id' }
    // A schema with no programmatic fields: the generator emits `never`.
    'taxonomy--plain': { record: { id: string }; programmatic: never; matchable: 'id' }
  }
}
