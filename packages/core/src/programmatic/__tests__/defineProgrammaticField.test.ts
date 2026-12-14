import { describe, it, expect, expectTypeOf } from 'vitest'
import { programmaticField } from '../defineProgrammaticField'
import type {
  BatchOptions,
  BatchRecord,
  ProgrammaticFieldOptions,
  ResolverContext,
} from '../defineProgrammaticField'
import { z } from 'zod'
import { z as rootZ } from '../../index'

describe('programmaticField', () => {
  it('returns a branded definition carrying options and resolver', async () => {
    const def = programmaticField(
      { schema: 'content--blog_post', field: 'blog_summary', cache: { ttl: 300 }, on_list: true },
      (ctx) => `${ctx.get('a')}-${ctx.get('b')}`,
    )
    expect(def.__manguito_programmatic).toBe(true)
    expect(def.schema).toBe('content--blog_post')
    expect(def.field).toBe('blog_summary')
    expect(def.cache).toEqual({ ttl: 300 })
    expect(def.on_list).toBe(true)

    const value = await def.resolve!({ get: (n) => (n === 'a' ? 'x' : 'y'), record: { a: 'x', b: 'y' } })
    expect(value).toBe('x-y')
  })

  it('defaults optional options to undefined (no cache, no list, no fallback)', () => {
    const def = programmaticField({ schema: 'content--x', field: 'y' }, () => null)
    expect(def.cache).toBeUndefined()
    expect(def.on_list).toBeUndefined()
    expect(def.fallback).toBeUndefined()
    expect(def.timeout).toBeUndefined()
  })

  it('carries returns and batch on the definition', () => {
    const returns = z.object({ id: z.string() })
    const def = programmaticField({
      schema: 's',
      field: 'f',
      returns,
      batch: { fetch: () => [], match: { field: 'ext_id', key: 'id' } },
    })
    expect(def.returns).toBe(returns)
    expect(def.batch!.match).toEqual({ field: 'ext_id', key: 'id' })
    expect('resolve' in def).toBe(false)
  })

  it('types the resolver return from returns', () => {
    programmaticField({ schema: 's', field: 'f', returns: z.object({ n: z.number() }) }, () => ({ n: 1 }))
    // @ts-expect-error resolver return does not match returns
    programmaticField({ schema: 's', field: 'f', returns: z.object({ n: z.number() }) }, () => ({ n: 'x' }))
    // @ts-expect-error neither resolver nor batch
    programmaticField({ schema: 's', field: 'f' })
  })

  it('re-exports z from the package root', () => {
    expect(typeof rootZ.int32).toBe('function')
  })
})

// Type-level checks: `tsc` (core's typecheck) is what fails them. With no
// generated schemas the interface is empty and every type is today's.
describe('types without generated schemas', () => {
  it('keeps ctx untyped: get returns unknown, record is a string-keyed record', () => {
    expectTypeOf<ResolverContext>().toEqualTypeOf<{
      get(fieldName: string): unknown
      readonly record: Readonly<Record<string, unknown>>
    }>()
    expectTypeOf<BatchRecord>().toEqualTypeOf<Readonly<Record<string, unknown>>>()
    programmaticField({ schema: 'content--whatever', field: 'x' }, (ctx) => {
      expectTypeOf(ctx.get('anything')).toEqualTypeOf<unknown>()
      expectTypeOf(ctx.record).toEqualTypeOf<Readonly<Record<string, unknown>>>()
      return null
    })
  })

  it('accepts any schema, field and match field', () => {
    expectTypeOf<ProgrammaticFieldOptions['schema']>().toEqualTypeOf<string>()
    expectTypeOf<ProgrammaticFieldOptions['field']>().toEqualTypeOf<string>()
    expectTypeOf<BatchOptions<unknown>['match']['field']>().toEqualTypeOf<string>()
    programmaticField({ schema: 'content--whatever', field: 'x' }, () => null)
    programmaticField({
      schema: 'content--whatever',
      field: 'x',
      batch: {
        fetch: (records) => {
          expectTypeOf(records).toEqualTypeOf<readonly Readonly<Record<string, unknown>>[]>()
          return []
        },
        match: { field: 'any', key: 'k' },
        map: (_upstream, ctx) => {
          expectTypeOf(ctx.get('anything')).toEqualTypeOf<unknown>()
          return null
        },
      },
    })
  })

  it('still types the resolver, map and fallback from returns', () => {
    const returns = z.object({ a: z.string() })
    // @ts-expect-error resolver return does not match returns
    programmaticField({ schema: 'content--whatever', field: 'x', returns }, () => ({ a: 1 }))
    // @ts-expect-error fallback does not match returns
    programmaticField({ schema: 'content--whatever', field: 'x', returns, fallback: { a: 1 } }, () => null)
    const match = { field: 'any', key: 'k' }
    programmaticField({ schema: 's', field: 'x', returns, batch: { fetch: () => [], match, map: () => ({ a: 'ok' }) } })
    // @ts-expect-error map return does not match returns
    programmaticField({ schema: 's', field: 'x', returns, batch: { fetch: () => [], match, map: () => ({ a: 1 }) } })
  })
})
