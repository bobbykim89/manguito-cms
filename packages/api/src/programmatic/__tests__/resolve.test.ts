import { describe, it, expect, vi } from 'vitest'
import { programmaticField, z, DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES, type ProgrammaticFieldDefinition } from '@bobbykim/manguito-cms-core'
import { createProgrammaticResolver, resolverKey, validateResolverBindings, type ResolverMap } from '../resolve'

function mapOf(...defs: ProgrammaticFieldDefinition[]): ResolverMap {
  return new Map(defs.map((d) => [resolverKey(d.schema, d.field), d]))
}

const SCHEMA = 'content--blog_post'

describe('createProgrammaticResolver', () => {
  it('resolves same-row derived fields and merges them into the item', async () => {
    const def = programmaticField({ schema: SCHEMA, field: 'summary' }, (ctx) => `${ctx.get('title')}!`)
    const { resolveItem } = createProgrammaticResolver(mapOf(def))
    const out = await resolveItem(SCHEMA, { id: '1', title: 'Hi' })
    expect(out).toEqual({ id: '1', title: 'Hi', summary: 'Hi!' })
  })

  it('coerces an undefined return to null', async () => {
    const def = programmaticField({ schema: SCHEMA, field: 'x' }, () => undefined as unknown as null)
    const { resolveItem } = createProgrammaticResolver(mapOf(def))
    const out = await resolveItem(SCHEMA, { id: '1' })
    expect(out['x']).toBeNull()
  })

  it('returns fallback when the resolver throws', async () => {
    const def = programmaticField({ schema: SCHEMA, field: 'x', fallback: 'N/A' }, () => { throw new Error('boom') })
    const { resolveItem } = createProgrammaticResolver(mapOf(def), { onError: () => {} })
    const out = await resolveItem(SCHEMA, { id: '1' })
    expect(out['x']).toBe('N/A')
  })

  it('returns fallback (null default) when the resolver exceeds its timeout', async () => {
    const def = programmaticField(
      { schema: SCHEMA, field: 'x', timeout: 20 },
      () => new Promise((r) => setTimeout(() => r('late'), 200)),
    )
    const { resolveItem } = createProgrammaticResolver(mapOf(def), { onError: () => {} })
    const out = await resolveItem(SCHEMA, { id: '1' })
    expect(out['x']).toBeNull()
  })

  it('does not cache a failed result (retries on next read)', async () => {
    let calls = 0
    const def = programmaticField(
      { schema: SCHEMA, field: 'x', cache: { ttl: 60 }, fallback: 'FB' },
      () => {
        calls++
        if (calls === 1) throw new Error('boom')
        return 'ok'
      },
    )
    const { resolveItem } = createProgrammaticResolver(mapOf(def), { onError: () => {} })
    const a = await resolveItem(SCHEMA, { id: '1' })
    expect(a['x']).toBe('FB')   // first call failed -> fallback, not cached
    const b = await resolveItem(SCHEMA, { id: '1' })
    expect(b['x']).toBe('ok')   // retried -> success
    expect(calls).toBe(2)
  })

  it('caches by item id for the ttl window', async () => {
    let counter = 0
    const fn = vi.fn(() => ++counter)
    const def = programmaticField({ schema: SCHEMA, field: 'ts', cache: { ttl: 60 } }, fn)
    const { resolveItem } = createProgrammaticResolver(mapOf(def))
    const a = await resolveItem(SCHEMA, { id: '1' })
    const b = await resolveItem(SCHEMA, { id: '1' })
    expect(a['ts']).toBe(b['ts'])
    expect(fn).toHaveBeenCalledTimes(1)
    const c = await resolveItem(SCHEMA, { id: '2' })
    expect(fn).toHaveBeenCalledTimes(2)
    expect(c['ts']).not.toBe(a['ts'])
  })

  it('resolveList resolves only on_list fields', async () => {
    const listed = programmaticField({ schema: SCHEMA, field: 'shown', on_list: true }, () => 'yes')
    const hidden = programmaticField({ schema: SCHEMA, field: 'hidden' }, () => 'no')
    const { resolveList } = createProgrammaticResolver(mapOf(listed, hidden))
    const out = await resolveList(SCHEMA, [{ id: '1' }, { id: '2' }])
    expect(out).toEqual([{ id: '1', shown: 'yes' }, { id: '2', shown: 'yes' }])
  })

  it('hasSchema reflects whether any field targets the schema', () => {
    const def = programmaticField({ schema: SCHEMA, field: 'x' }, () => null)
    const r = createProgrammaticResolver(mapOf(def))
    expect(r.hasSchema(SCHEMA)).toBe(true)
    expect(r.hasSchema('content--other')).toBe(false)
  })
})

// The cache keeps at most maxEntries entries across every field, dropping the
// least recently used (docs/superpowers/specs/2026-12-22-programmatic-cache-size-limit-design.md).
describe('createProgrammaticResolver — cache size limit', () => {
  // A cached field whose resolver counts its calls per item id.
  function counted(field = 'x', schema = SCHEMA, ttl = 60) {
    const calls = new Map<string, number>()
    const def = programmaticField({ schema, field, cache: { ttl } }, (ctx) => {
      const id = String(ctx.get('id'))
      calls.set(id, (calls.get(id) ?? 0) + 1)
      return id
    })
    return { def, calls }
  }

  it('evicts once the limit is reached', async () => {
    // MUTATION: no eviction; A stays cached and resolves once.
    const { def, calls } = counted()
    const { resolveItem } = createProgrammaticResolver(mapOf(def), { maxEntries: 2 })
    for (const id of ['A', 'B', 'C', 'A']) await resolveItem(SCHEMA, { id })
    expect(calls.get('A')).toBe(2)
  })

  it('evicts the least recently used entry, not the oldest', async () => {
    // MUTATION: don't move a hit to the newest end; A is evicted instead of B.
    const { def, calls } = counted()
    const { resolveItem } = createProgrammaticResolver(mapOf(def), { maxEntries: 2 })
    for (const id of ['A', 'B', 'A', 'C', 'A', 'B']) await resolveItem(SCHEMA, { id })
    expect({ A: calls.get('A'), B: calls.get('B') }).toEqual({ A: 1, B: 2 })
  })

  it('counts every field against one limit', async () => {
    // MUTATION: a separate limit per field.
    const x = counted('x')
    const y = counted('y')
    const { resolveItem } = createProgrammaticResolver(mapOf(x.def, y.def), { maxEntries: 2 })
    for (const id of ['1', '2', '1']) await resolveItem(SCHEMA, { id })
    expect({ x: x.calls.get('1'), y: y.calls.get('1') }).toEqual({ x: 2, y: 2 })
  })

  it('caches nothing with maxEntries 0', async () => {
    // MUTATION: treat 0 as "no limit".
    const { def, calls } = counted()
    const { resolveItem } = createProgrammaticResolver(mapOf(def), { maxEntries: 0 })
    await resolveItem(SCHEMA, { id: '1' })
    await resolveItem(SCHEMA, { id: '1' })
    expect(calls.get('1')).toBe(2)
  })

  it('defaults to DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES', async () => {
    // Review Focus #5. MUTATION: default to no limit.
    const { def, calls } = counted()
    const { resolveItem } = createProgrammaticResolver(mapOf(def))
    for (let i = 0; i <= DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES; i++) await resolveItem(SCHEMA, { id: String(i) })
    await resolveItem(SCHEMA, { id: '0' })
    expect(calls.get('0')).toBe(2)
    await resolveItem(SCHEMA, { id: String(DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES) })
    expect(calls.get(String(DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES))).toBe(1)
  })

  it('does not evict another entry when an expired entry is stored again', async () => {
    // Review Focus #1. MUTATION: evict before setting whenever
    // `cache.size >= maxEntries`, without checking whether the key is already
    // there. Storing Q again then evicts P.
    const OTHER = 'content--other'
    const p = counted('p', SCHEMA, 60)
    const q = counted('q', OTHER, 1)
    const { resolveItem } = createProgrammaticResolver(mapOf(p.def, q.def), { maxEntries: 2 })
    await resolveItem(SCHEMA, { id: '1' })
    await resolveItem(OTHER, { id: '1' })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 2_000)
    try {
      await resolveItem(OTHER, { id: '1' }) // expired: resolved and stored again
      await resolveItem(SCHEMA, { id: '1' })
    } finally {
      clock.mockRestore()
    }
    expect({ p: p.calls.get('1'), q: q.calls.get('1') }).toEqual({ p: 1, q: 2 })
  })

  it('moves an entry stored again to the newest end', async () => {
    // MUTATION: drop `cache.delete(key)` before `cache.set` in store. A
    // refreshed entry then keeps its old place at the front and is evicted
    // before older entries.
    const OTHER = 'content--other'
    const p = counted('p', SCHEMA, 60)
    const q = counted('q', OTHER, 1)
    const { resolveItem } = createProgrammaticResolver(mapOf(p.def, q.def), { maxEntries: 2 })
    await resolveItem(OTHER, { id: '1' }) // q:1, ttl 1
    await resolveItem(SCHEMA, { id: '1' }) // p:1, ttl 60
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 2_000)
    try {
      await resolveItem(OTHER, { id: '1' }) // q:1 expired: resolved and stored again, now the newest
      await resolveItem(SCHEMA, { id: '2' }) // full: evicts the least recently used, p:1
      await resolveItem(OTHER, { id: '1' }) // still cached
    } finally {
      clock.mockRestore()
    }
    expect(q.calls.get('1')).toBe(2)
  })

  it.each([0, -1, NaN])('does not store entries for a field with a ttl of %s', async (ttl) => {
    // A ttl that isn't above 0 can never be a hit, so storing it would only
    // evict other fields' live entries. MUTATION: store regardless of ttl,
    // or check only ttl <= 0 (NaN slips through).
    const live = counted('live', SCHEMA, 60)
    const off = counted('off', 'content--other', ttl)
    const { resolveItem } = createProgrammaticResolver(mapOf(live.def, off.def), { maxEntries: 2 })
    await resolveItem(SCHEMA, { id: '1' })
    for (const id of ['1', '2', '3']) await resolveItem('content--other', { id })
    await resolveItem(SCHEMA, { id: '1' })
    expect(live.calls.get('1')).toBe(1)
  })
})

describe('resolveField', () => {
  type Rec = Record<string, unknown>
  const recs = (...exts: unknown[]): Rec[] => exts.map((ext, i) => ({ id: String(i + 1), ext }))
  function batchDef(
    fetch: (records: readonly Rec[]) => unknown,
    extra: Record<string, unknown> = {},
    resolve?: () => unknown,
  ): ProgrammaticFieldDefinition {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const opts: any = {
      schema: SCHEMA,
      field: 'x',
      fallback: 'none',
      batch: { fetch, match: { field: 'ext', key: '_id' } },
      ...extra,
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return programmaticField(opts, resolve as any)
  }

  it('calls batch fetch once for a list and matches by key', async () => {
    const fetch = vi.fn(async (_r: readonly Rec[]) => [{ _id: 'c' }, { _id: 'a' }])
    const { resolveField } = createProgrammaticResolver(mapOf(batchDef(fetch)))
    const rows = recs('a', 'b', 'c')
    const out = await resolveField(SCHEMA, 'x', rows, 'list')
    expect(out).toEqual([{ _id: 'a' }, 'none', { _id: 'c' }])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]![0]).toEqual(rows)
  })

  it('matches a numeric record value to a string upstream key', async () => {
    const fetch = async () => [{ _id: '12345' }]
    const { resolveField } = createProgrammaticResolver(mapOf(batchDef(fetch)))
    expect(await resolveField(SCHEMA, 'x', recs(12345), 'list')).toEqual([{ _id: '12345' }])
  })

  it('uses the per-item resolver for a single item when both exist', async () => {
    const fetch = vi.fn(async (_r: readonly Rec[]) => [{ _id: 'a' }])
    const def = batchDef(fetch, {}, () => 'per-item')
    const { resolveField } = createProgrammaticResolver(mapOf(def))
    expect(await resolveField(SCHEMA, 'x', recs('a'), 'item')).toEqual(['per-item'])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('uses batch for a list when both resolve and batch exist', async () => {
    const fetch = vi.fn(async (_r: readonly Rec[]) => [{ _id: 'a' }, { _id: 'b' }])
    const resolve = vi.fn(() => 'per-item')
    const def = batchDef(fetch, {}, resolve)
    const { resolveField } = createProgrammaticResolver(mapOf(def))
    expect(await resolveField(SCHEMA, 'x', recs('a', 'b'), 'list')).toEqual([{ _id: 'a' }, { _id: 'b' }])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('calls fetch with one record for a batch-only single item', async () => {
    const fetch = vi.fn(async (_r: readonly Rec[]) => [{ _id: 'a' }])
    const { resolveField } = createProgrammaticResolver(mapOf(batchDef(fetch)))
    const rows = recs('a')
    expect(await resolveField(SCHEMA, 'x', rows, 'item')).toEqual([{ _id: 'a' }])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]![0]).toEqual(rows)
  })

  it('gives every record fallback when fetch rejects, times out, or returns a non-array', async () => {
    const cases: Array<[string, () => unknown, Record<string, unknown>]> = [
      ['reject', async () => { throw new Error('boom') }, {}],
      ['timeout', () => new Promise(() => {}), { timeout: 20 }],
      ['non-array', async () => ({ data: [] }), {}],
    ]
    for (const [, fetch, extra] of cases) {
      const onError = vi.fn()
      const { resolveField } = createProgrammaticResolver(mapOf(batchDef(fetch, extra)), { onError })
      const out = await resolveField(SCHEMA, 'x', recs('a', 'b', 'c'), 'list')
      expect(out).toEqual(['none', 'none', 'none'])
      expect(onError).toHaveBeenCalledTimes(1)
      expect(onError.mock.calls[0]![0]).toContain(`${SCHEMA}::x`)
      expect(onError.mock.calls[0]![0]).toContain('3')
    }
  })

  it('isolates a map throw to its own record', async () => {
    const def = batchDef(async () => [{ _id: 'a' }, { _id: 'b' }], {})
    def.batch!.map = (u) => {
      if (u['_id'] === 'a') throw new Error('bad')
      return 'ok'
    }
    const onError = vi.fn()
    const { resolveField } = createProgrammaticResolver(mapOf(def), { onError })
    expect(await resolveField(SCHEMA, 'x', recs('a', 'b'), 'list')).toEqual(['none', 'ok'])
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('returns zod parsed output and falls back on a failed parse', async () => {
    const def = batchDef(async () => [{ _id: 'a', id: 'a', extra: 1 }, { _id: 'b', id: 1 }], {
      returns: z.object({ id: z.string() }),
    })
    const onError = vi.fn()
    const { resolveField } = createProgrammaticResolver(mapOf(def), { onError })
    expect(await resolveField(SCHEMA, 'x', recs('a', 'b'), 'list')).toEqual([{ id: 'a' }, 'none'])
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('serves cache hits without passing them to fetch, and never caches fallback', async () => {
    const fetch = vi.fn(async (r: readonly Rec[]) => (r.length === 2 ? [{ _id: 'a' }] : [{ _id: 'b' }]))
    const { resolveField } = createProgrammaticResolver(mapOf(batchDef(fetch, { cache: { ttl: 60 } })))
    const rows = recs('a', 'b')
    expect(await resolveField(SCHEMA, 'x', rows, 'list')).toEqual([{ _id: 'a' }, 'none'])
    expect(await resolveField(SCHEMA, 'x', rows, 'list')).toEqual([{ _id: 'a' }, { _id: 'b' }])
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[1]![0]).toEqual([rows[1]])
  })

  it('keeps a batch resolver within the cache size limit', async () => {
    // Review Focus #2. MUTATION: skip the eviction in the batch path (a stays
    // cached), or don't cache batch results at all (c is fetched again).
    const fetch = vi.fn(async (r: readonly Rec[]) => r.map((rec) => ({ _id: rec['ext'] })))
    const { resolveField } = createProgrammaticResolver(mapOf(batchDef(fetch, { cache: { ttl: 60 } })), { maxEntries: 2 })
    const rows = recs('a', 'b', 'c')
    expect(await resolveField(SCHEMA, 'x', rows, 'list')).toEqual([{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }])
    // a was evicted to make room for c, so it is fetched again; storing it evicts b.
    expect(await resolveField(SCHEMA, 'x', [rows[0]!], 'list')).toEqual([{ _id: 'a' }])
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[1]![0]).toEqual([rows[0]])
    // c was not evicted, so it is still served from the cache.
    expect(await resolveField(SCHEMA, 'x', [rows[2]!], 'list')).toEqual([{ _id: 'c' }])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('does not call fetch when every record is cached', async () => {
    const fetch = vi.fn(async () => [{ _id: 'a' }])
    const { resolveField } = createProgrammaticResolver(mapOf(batchDef(fetch, { cache: { ttl: 60 } })))
    await resolveField(SCHEMA, 'x', recs('a'), 'list')
    await resolveField(SCHEMA, 'x', recs('a'), 'list')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('caps per-item list resolution at 10 in flight', async () => {
    let cur = 0
    let max = 0
    const def = programmaticField({ schema: SCHEMA, field: 'x' }, async () => {
      cur++
      max = Math.max(max, cur)
      await new Promise((r) => setTimeout(r, 5))
      cur--
      return 'v'
    })
    const { resolveField } = createProgrammaticResolver(mapOf(def))
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: String(i) }))
    const out = await resolveField(SCHEMA, 'x', rows, 'list')
    expect(out).toHaveLength(25)
    expect(max).toBe(10)
  })
})

describe('resolveField — review fixes', () => {
  type Rec = Record<string, unknown>
  const recs = (...exts: unknown[]): Rec[] => exts.map((ext, i) => ({ id: String(i + 1), ext }))
  const shape = z.object({ name: z.string() })

  it('serves a per-item null as null with returns set: not validated, not logged, cached', async () => {
    const resolve = vi.fn(() => null)
    const def = programmaticField(
      { schema: SCHEMA, field: 'x', returns: shape, cache: { ttl: 60 }, fallback: { name: 'FB' } },
      resolve,
    )
    const onError = vi.fn()
    const { resolveItem } = createProgrammaticResolver(mapOf(def), { onError })
    expect((await resolveItem(SCHEMA, { id: '1' }))['x']).toBeNull()
    expect((await resolveItem(SCHEMA, { id: '1' }))['x']).toBeNull()
    expect(onError).not.toHaveBeenCalled()
    expect(resolve).toHaveBeenCalledTimes(1)
  })

  it('serves a map null as null with returns set: not validated, not logged, cached', async () => {
    const fetch = vi.fn(async () => [{ _id: 'a' }])
    const map = vi.fn(() => null)
    const def = programmaticField({
      schema: SCHEMA,
      field: 'x',
      returns: shape,
      cache: { ttl: 60 },
      fallback: { name: 'FB' },
      batch: { fetch, match: { field: 'ext', key: '_id' }, map },
    })
    const onError = vi.fn()
    const { resolveField } = createProgrammaticResolver(mapOf(def), { onError })
    expect(await resolveField(SCHEMA, 'x', recs('a'), 'list')).toEqual([null])
    expect(await resolveField(SCHEMA, 'x', recs('a'), 'list')).toEqual([null])
    expect(onError).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(map).toHaveBeenCalledTimes(1)
  })

  it('treats a throwing refine in returns as a failed parse and never rejects', async () => {
    const returns = z.object({ a: z.string() }).refine(() => {
      throw new Error('x')
    })
    const def = programmaticField(
      { schema: SCHEMA, field: 'x', on_list: true, returns, fallback: null },
      () => ({ a: 'v' }),
    )
    const onError = vi.fn()
    const { resolveList } = createProgrammaticResolver(mapOf(def), { onError })
    const out = await resolveList(SCHEMA, [{ id: '1' }, { id: '2' }])
    expect(out).toEqual([{ id: '1', x: null }, { id: '2', x: null }])
    expect(onError).toHaveBeenCalledTimes(2)
    expect(onError.mock.calls[0]![0]).toContain('x')
  })

  it('validates an async refine in returns', async () => {
    const returns = z.object({ a: z.string() }).refine(async () => true)
    const def = programmaticField(
      { schema: SCHEMA, field: 'x', on_list: true, returns },
      () => ({ a: 'v' }),
    )
    const onError = vi.fn()
    const { resolveList } = createProgrammaticResolver(mapOf(def), { onError })
    const out = await resolveList(SCHEMA, [{ id: '1' }, { id: '2' }])
    expect(out).toEqual([{ id: '1', x: { a: 'v' } }, { id: '2', x: { a: 'v' } }])
    expect(onError).not.toHaveBeenCalled()
  })

  it('gives fallback for a value an async refine rejects, and keeps the accepted one', async () => {
    const returns = z.object({ a: z.string() }).refine(async (v) => v.a !== 'bad')
    const def = programmaticField(
      { schema: SCHEMA, field: 'x', on_list: true, returns, fallback: { a: 'FB' } },
      (ctx) => ({ a: String(ctx.get('id')) }),
    )
    const onError = vi.fn()
    const { resolveList } = createProgrammaticResolver(mapOf(def), { onError })
    const out = await resolveList(SCHEMA, [{ id: 'ok' }, { id: 'bad' }])
    expect(out).toEqual([{ id: 'ok', x: { a: 'ok' } }, { id: 'bad', x: { a: 'FB' } }])
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('bounds async returns validation by timeout: a hung refine gives fallback, not a hung response', async () => {
    const returns = z.string().refine((v) => (v === 'hang' ? new Promise<boolean>(() => {}) : Promise.resolve(true)))
    const def = programmaticField(
      { schema: SCHEMA, field: 'x', on_list: true, timeout: 20, returns, fallback: 'FB' },
      (ctx) => String(ctx.get('id')),
    )
    const onError = vi.fn()
    const { resolveList } = createProgrammaticResolver(mapOf(def), { onError })
    const out = await resolveList(SCHEMA, [{ id: 'hang' }, { id: 'fine' }])
    expect(out).toEqual([{ id: 'hang', x: 'FB' }, { id: 'fine', x: 'fine' }])
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0]).toContain('timed out')
  }, 2000)

  it('bounds batch.map by timeout: a hung map gives fallback, other records are kept', async () => {
    const def = programmaticField({
      schema: SCHEMA,
      field: 'x',
      timeout: 20,
      fallback: 'FB',
      batch: {
        fetch: async () => [{ _id: 'a' }, { _id: 'b' }],
        match: { field: 'ext', key: '_id' },
        map: (u) => (u['_id'] === 'a' ? new Promise<never>(() => {}) : 'ok'),
      },
    })
    const onError = vi.fn()
    const { resolveField } = createProgrammaticResolver(mapOf(def), { onError })
    expect(await resolveField(SCHEMA, 'x', recs('a', 'b'), 'list')).toEqual(['FB', 'ok'])
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0]).toContain('timeout')
  }, 2000)

  it('caps per-item on_list resolution at 10 in flight across all fields of one list', async () => {
    let cur = 0
    let max = 0
    const slow = async (): Promise<string> => {
      cur++
      max = Math.max(max, cur)
      await new Promise((r) => setTimeout(r, 5))
      cur--
      return 'v'
    }
    const a = programmaticField({ schema: SCHEMA, field: 'a', on_list: true }, slow)
    const b = programmaticField({ schema: SCHEMA, field: 'b', on_list: true }, slow)
    const { resolveList } = createProgrammaticResolver(mapOf(a, b))
    const rows = Array.from({ length: 10 }, (_, i) => ({ id: String(i) }))
    const out = await resolveList(SCHEMA, rows)
    expect(out.every((r) => r['a'] === 'v' && r['b'] === 'v')).toBe(true)
    expect(max).toBe(10)
  })

  it('caps batch.map at 10 in flight', async () => {
    let cur = 0
    let max = 0
    const ids = Array.from({ length: 25 }, (_, i) => `u${i}`)
    const def = programmaticField({
      schema: SCHEMA,
      field: 'x',
      on_list: true,
      batch: {
        fetch: async () => ids.map((_id) => ({ _id })),
        match: { field: 'ext', key: '_id' },
        map: async (u) => {
          cur++
          max = Math.max(max, cur)
          await new Promise((r) => setTimeout(r, 5))
          cur--
          return String(u['_id'])
        },
      },
    })
    const { resolveField } = createProgrammaticResolver(mapOf(def))
    expect(await resolveField(SCHEMA, 'x', recs(...ids), 'list')).toEqual(ids)
    expect(max).toBe(10)
  })

  it('names the first zod issue path and message in the validation failure log', async () => {
    const returns = z.object({ author: z.object({ name: z.string() }) })
    const def = programmaticField(
      { schema: SCHEMA, field: 'x', returns },
      () => ({ author: { name: 5 } }) as never,
    )
    const onError = vi.fn()
    const { resolveItem } = createProgrammaticResolver(mapOf(def), { onError })
    await resolveItem(SCHEMA, { id: '1' })
    expect(onError).toHaveBeenCalledTimes(1)
    const line = onError.mock.calls[0]![0] as string
    expect(line).toContain(`${SCHEMA}::x`)
    expect(line).toContain('author.name')
    expect(line).toMatch(/expected string/i)
  })
})

describe('validateResolverBindings', () => {
  const registry = {
    content_types: {
      'content--blog_post': {
        schema_type: 'content-type',
        name: 'content--blog_post',
        fields: [
          { name: 'title', field_type: 'text/plain' },
          { name: 'ext_id', field_type: 'text/plain' },
          { name: 'price_key', field_type: 'float' },
          { name: 'old_id', field_type: 'text/plain', removed: true },
          { name: 'hero', field_type: 'image' },
          { name: 'summary', field_type: 'programmatic' },
          { name: 'other', field_type: 'programmatic' },
        ],
      },
    },
    taxonomy_types: {
      'taxonomy--tag': {
        schema_type: 'taxonomy-type',
        name: 'taxonomy--tag',
        fields: [{ name: 'label', field_type: 'programmatic' }],
      },
    },
  } as unknown as import('@bobbykim/manguito-cms-core').SchemaRegistry

  const other = programmaticField({ schema: 'content--blog_post', field: 'other' }, () => null)
  const tag = programmaticField({ schema: 'taxonomy--tag', field: 'label' }, () => null)

  // Builds a summary definition from raw options so invalid shapes can be tested.
  function summary(extra: Record<string, unknown>): ProgrammaticFieldDefinition {
    return {
      __manguito_programmatic: true,
      schema: 'content--blog_post',
      field: 'summary',
      ...extra,
    } as ProgrammaticFieldDefinition
  }
  const batch = (match: unknown) => ({ fetch: () => [], match }) as never
  const run = (def: ProgrammaticFieldDefinition) => () =>
    validateResolverBindings(registry, mapOf(def, other, tag))

  it('passes when every programmatic field has exactly one resolver', () => {
    const def = programmaticField({ schema: 'content--blog_post', field: 'summary' }, () => null)
    expect(run(def)).not.toThrow()
  })

  it('throws when a programmatic field has no resolver', () => {
    expect(() => validateResolverBindings(registry, mapOf(other, tag))).toThrow(/summary/)
  })

  it('throws when a resolver targets a non-existent field', () => {
    const def = programmaticField({ schema: 'content--blog_post', field: 'ghost' }, () => null)
    expect(() => validateResolverBindings(registry, mapOf(summary({ resolve: () => null }), other, tag, def))).toThrow(/ghost/)
  })

  it('rejects a definition with neither resolve nor batch.fetch, and passes once a resolver is passed', () => {
    expect(run(summary({}))).toThrow(/summary[\s\S]*pass a resolver function or a batch option/)
    expect(run(summary({ resolve: () => null }))).not.toThrow()
    expect(run(summary({ batch: batch({ field: 'id', key: 'id' }) }))).not.toThrow()
  })

  it('rejects batch without a fetch function, and passes once fetch is set or batch is removed', () => {
    const noFetch = { match: { field: 'id', key: 'id' } }
    const msg = /summary[\s\S]*set batch\.fetch to a function, or remove batch/
    expect(run(summary({ resolve: () => null, batch: noFetch }))).toThrow(msg)
    expect(run(summary({ batch: noFetch }))).toThrow(msg)
    expect(run(summary({ batch: { ...noFetch, fetch: 'nope' } }))).toThrow(msg)
    expect(run(summary({ resolve: () => null, batch: { ...noFetch, fetch: () => [] } }))).not.toThrow()
    expect(run(summary({ resolve: () => null }))).not.toThrow()
  })

  it('rejects batch without a string match.field and match.key, and passes once set', () => {
    expect(run(summary({ batch: batch(undefined) }))).toThrow(/summary[\s\S]*set batch\.match: \{ field, key \}/)
    expect(run(summary({ batch: batch({ field: 'id' }) }))).toThrow(/set batch\.match/)
    expect(run(summary({ batch: batch({ key: 'id' }) }))).toThrow(/set batch\.match/)
    expect(run(summary({ batch: batch({ field: 'id', key: 'id' }) }))).not.toThrow()
  })

  it('rejects a match.field that is not allowed, and passes once the suggested match is used', () => {
    const msg = /summary[\s\S]*match on id, slug, or a text\/plain, integer or enum field/
    expect(run(summary({ batch: batch({ field: 'hero', key: 'id' }) }))).toThrow(msg)
    // A float reads back as Postgres prints it ("4.5000") and never matches.
    expect(run(summary({ batch: batch({ field: 'price_key', key: 'id' }) }))).toThrow(msg)
    // A removed field is not in the record, so every row would fall back.
    expect(run(summary({ batch: batch({ field: 'old_id', key: 'id' }) }))).toThrow(msg)
    expect(run(summary({ batch: batch({ field: 'other', key: 'id' }) }))).toThrow(msg)
    expect(run(summary({ batch: batch({ field: 'ghost', key: 'id' }) }))).toThrow(msg)
    expect(run(summary({ batch: batch({ field: 'id', key: 'id' }) }))).not.toThrow()
    expect(run(summary({ batch: batch({ field: 'ext_id', key: 'id' }) }))).not.toThrow()
  })

  it('allows slug on a content type but not on a taxonomy type', () => {
    expect(run(summary({ batch: batch({ field: 'slug', key: 'id' }) }))).not.toThrow()
    const taxo = {
      __manguito_programmatic: true,
      schema: 'taxonomy--tag',
      field: 'label',
      batch: batch({ field: 'slug', key: 'id' }),
    } as ProgrammaticFieldDefinition
    const call = (d: ProgrammaticFieldDefinition) => () =>
      validateResolverBindings(registry, mapOf(summary({ resolve: () => null }), other, d))
    expect(call(taxo)).toThrow(/taxonomy--tag::label[\s\S]*match on id, slug/)
    expect(call({ ...taxo, batch: batch({ field: 'id', key: 'id' }) })).not.toThrow()
  })

  it('rejects a fallback that fails returns, and passes once fallback satisfies returns or is null', () => {
    const returns = z.string()
    expect(run(summary({ resolve: () => null, returns, fallback: 5 }))).toThrow(
      /summary[\s\S]*make fallback satisfy returns, or set it to null/,
    )
    expect(run(summary({ resolve: () => null, returns, fallback: 'ok' }))).not.toThrow()
    expect(run(summary({ resolve: () => null, returns, fallback: null }))).not.toThrow()
    expect(run(summary({ resolve: () => null, returns }))).not.toThrow()
  })

  it('skips the startup fallback check for an async refine instead of crashing', () => {
    const returns = z.string().refine(async (v) => v.length > 0)
    expect(run(summary({ resolve: () => null, returns, fallback: 'n/a' }))).not.toThrow()
  })

  it('reports a refine that throws on fallback, and passes once fallback is null', () => {
    const returns = z.string().refine(() => {
      throw new Error('refine boom')
    })
    expect(run(summary({ resolve: () => null, returns, fallback: 'x' }))).toThrow(
      /summary {2}\(returns threw: refine boom\)[\s\S]*set it to null/,
    )
    expect(run(summary({ resolve: () => null, returns, fallback: null }))).not.toThrow()
  })
})
