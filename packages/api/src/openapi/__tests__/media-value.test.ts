import { describe, it, expectTypeOf } from 'vitest'
import type { z } from '@hono/zod-openapi'
import type { MediaValue } from '@bobbykim/manguito-cms-core'
import { publicMediaSchema } from '../field-schemas'

// Type-level: api's typecheck fails if core's MediaValue (what a programmatic
// resolver reads for a media field) and the public media object drift apart.
describe('MediaValue', () => {
  it('equals the public media object the OpenAPI document describes', () => {
    // MUTATION: leave reference_count on MediaValue.
    expectTypeOf<z.output<ReturnType<typeof publicMediaSchema>>>().toEqualTypeOf<MediaValue>()
  })
})
