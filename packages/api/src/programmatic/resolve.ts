// core's z, the instance resolver files build `returns` with.
import { z, matchableFieldNames, DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES } from '@bobbykim/manguito-cms-core'
import type {
  ProgrammaticFieldDefinition,
  ResolverContext,
  SchemaRegistry,
  ParsedContentType,
  ParsedTaxonomyType,
} from '@bobbykim/manguito-cms-core'

export type ResolverMap = Map<string, ProgrammaticFieldDefinition>

const DEFAULT_TIMEOUT_MS = 5000
const LIST_CONCURRENCY = 10

export function resolverKey(schema: string, field: string): string {
  return `${schema}::${field}`
}

// ─── Boot-time binding validation ─────────────────────────────────────────────

// Startup guard (throws, like createCmsApp's storage/roles checks): every
// programmatic field must have exactly one resolver, and every resolver must
// target an existing programmatic field.
export function validateResolverBindings(
  registry: SchemaRegistry,
  resolvers: ResolverMap,
): void {
  const declared = new Set<string>()
  const contentTypes = Object.values(registry.content_types) as ParsedContentType[]
  const schemas: Array<ParsedContentType | ParsedTaxonomyType> = [
    ...contentTypes,
    ...(Object.values(registry.taxonomy_types) as ParsedTaxonomyType[]),
  ]
  const schemaByName = new Map(schemas.map((s) => [s.name, s]))
  for (const schema of schemas) {
    for (const field of schema.fields) {
      if (field.field_type === 'programmatic') {
        declared.add(resolverKey(schema.name, field.name))
      }
    }
  }

  const missing: string[] = []
  for (const key of declared) if (!resolvers.has(key)) missing.push(key)

  const orphans: string[] = []
  for (const key of resolvers.keys()) if (!declared.has(key)) orphans.push(key)

  const noResolver: string[] = []
  const noFetch: string[] = []
  const noMatch: string[] = []
  const badMatch: string[] = []
  const badFallback: string[] = []
  for (const [key, def] of resolvers) {
    const batch = def.batch
    const hasBatch = batch !== undefined && batch !== null
    if (hasBatch && typeof batch.fetch !== 'function') noFetch.push(key)
    else if (!hasBatch && typeof def.resolve !== 'function') noResolver.push(key)
    if (hasBatch) {
      const match = batch.match as { field?: unknown; key?: unknown } | undefined
      if (typeof match?.field !== 'string' || typeof match?.key !== 'string') {
        noMatch.push(key)
      } else {
        const schema = schemaByName.get(def.schema)
        if (schema) {
          const allowed = matchableFieldNames(schema).includes(match.field)
          if (!allowed) badMatch.push(`${key}  (match.field "${match.field}")`)
        }
      }
    }
    if (def.returns && def.fallback !== null && def.fallback !== undefined) {
      try {
        if (!def.returns.safeParse(def.fallback).success) badFallback.push(key)
      } catch (err) {
        // An async refine cannot be checked synchronously here; the runtime
        // check (safeParseAsync) still validates every resolved value.
        if (!(err instanceof z.core.$ZodAsyncError)) {
          badFallback.push(`${key}  (returns threw: ${err instanceof Error ? err.message : String(err)})`)
        }
      }
    }
  }

  if (
    missing.length === 0 &&
    orphans.length === 0 &&
    noResolver.length === 0 &&
    noFetch.length === 0 &&
    noMatch.length === 0 &&
    badMatch.length === 0 &&
    badFallback.length === 0
  ) {
    return
  }

  const lines: string[] = ['✗ Programmatic field resolver bindings are invalid.']
  if (missing.length > 0) {
    lines.push('', '  Declared as `type: "programmatic"` but no resolver found:')
    for (const k of missing) lines.push(`    - ${k}  (add a programmaticField in src/programmatic)`)
  }
  if (orphans.length > 0) {
    lines.push('', '  Resolver has no matching programmatic field in the schema:')
    for (const k of orphans) lines.push(`    - ${k}`)
  }
  if (noResolver.length > 0) {
    lines.push('', '  Neither a resolve function nor batch.fetch is defined:')
    for (const k of noResolver) lines.push(`    - ${k}  (pass a resolver function or a batch option)`)
  }
  if (noFetch.length > 0) {
    lines.push('', '  batch is set but batch.fetch is not a function:')
    for (const k of noFetch) lines.push(`    - ${k}  (set batch.fetch to a function, or remove batch)`)
  }
  if (noMatch.length > 0) {
    lines.push('', '  batch.match is missing a string field or key:')
    for (const k of noMatch) lines.push(`    - ${k}  (set batch.match: { field, key })`)
  }
  if (badMatch.length > 0) {
    lines.push('', '  batch.match.field cannot be matched on:')
    for (const k of badMatch) {
      lines.push(`    - ${k}  (match on id, slug, or a text/plain, integer or enum field)`)
    }
  }
  if (badFallback.length > 0) {
    lines.push('', '  fallback does not satisfy returns:')
    for (const k of badFallback) lines.push(`    - ${k}  (make fallback satisfy returns, or set it to null)`)
  }
  lines.push('', 'Exiting.')
  throw new Error(lines.join('\n'))
}

// ─── Runtime resolution ───────────────────────────────────────────────────────

function buildContext(row: Record<string, unknown>): ResolverContext {
  return {
    get: (name) => row[name],
    record: row,
  }
}

async function withTimeout<T>(p: Promise<T>, ms: number, message = 'resolver timeout'): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  try {
    return await Promise.race([p, timeout])
  } finally {
    clearTimeout(timer!)
  }
}

// Runs one resolver against one row; never throws. Failure/timeout → fallback.
async function runOne(
  def: ProgrammaticFieldDefinition,
  row: Record<string, unknown>,
  onError: (message: string) => void,
): Promise<{ value: unknown; failed: boolean }> {
  const fallback = def.fallback ?? null
  try {
    const resolve = def.resolve
    if (!resolve) throw new Error('no resolver defined') // unreachable: guarded by startup validation (validateResolverBindings)
    const result = await withTimeout(
      Promise.resolve(resolve(buildContext(row))),
      def.timeout ?? DEFAULT_TIMEOUT_MS,
    )
    return { value: result === undefined ? null : result, failed: false }
  } catch (err) {
    onError(
      `⚠ programmatic field ${resolverKey(def.schema, def.field)} failed: ${err instanceof Error ? err.message : String(err)}`,
    )
    return { value: fallback, failed: true }
  }
}

// Bounds how many tasks run at once. One limiter shared by several calls caps
// their combined in-flight count.
export type Limiter = <T>(task: () => Promise<T>) => Promise<T>

function createLimiter(limit: number): Limiter {
  let active = 0
  const queue: Array<() => void> = []
  // A finished task hands its slot straight to the next waiter, so a caller
  // arriving in between cannot take it and push the count past `limit`.
  const release = (): void => {
    const next = queue.shift()
    if (next) next()
    else active--
  }
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>((r) => queue.push(r))
    else active++
    try {
      return await task()
    } finally {
      release()
    }
  }
}

export function createProgrammaticResolver(
  resolvers: ResolverMap,
  options?: {
    onError?: (message: string) => void
    /** The most cache entries kept across every field; `0` caches nothing.
     *  The caller checks it (`resolveProgrammaticCache`). */
    maxEntries?: number
  },
) {
  const maxEntries = options?.maxEntries ?? DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES
  const onError =
    options?.onError ??
    ((message: string) => {
      process.stderr.write(message + '\n')
    })

  // Group definitions by schema once.
  const bySchema = new Map<string, ProgrammaticFieldDefinition[]>()
  for (const def of resolvers.values()) {
    const arr = bySchema.get(def.schema) ?? []
    arr.push(def)
    bySchema.set(def.schema, arr)
  }

  // Per-process cache. Key = schema::field::itemId. Kept in least-recently-
  // used order: a Map iterates in insertion order, so a hit or a store moves
  // its key to the end (delete, then set) and eviction takes the first key.
  // An expired entry nobody reads again drifts to the front and goes first.
  const cache = new Map<string, { value: unknown; expires: number }>()

  function definition(schema: string, field: string): ProgrammaticFieldDefinition | undefined {
    return resolvers.get(resolverKey(schema, field))
  }

  function cacheKey(def: ProgrammaticFieldDefinition, row: Record<string, unknown>): string | null {
    const itemId = row['id'] !== undefined ? String(row['id']) : ''
    if (!def.cache || !itemId) return null
    return `${resolverKey(def.schema, def.field)}::${itemId}`
  }

  // Applies `returns` to a successfully resolved value; failure → fallback.
  // A null value is served as-is: null is always allowed and never validated.
  // Never throws: a refine that throws counts as a failed parse. Bounded by the
  // field's timeout, so a hung async refine cannot hold the response.
  async function validate(
    def: ProgrammaticFieldDefinition,
    value: unknown,
  ): Promise<{ value: unknown; failed: boolean }> {
    if (!def.returns || value === null) return { value, failed: false }
    let reason: string
    try {
      const parsed = await withTimeout(
        def.returns.safeParseAsync(value),
        def.timeout ?? DEFAULT_TIMEOUT_MS,
        'timed out',
      )
      if (parsed.success) return { value: parsed.data, failed: false }
      const issue = parsed.error.issues[0]
      const at = issue && issue.path.length > 0 ? ` at ${issue.path.map(String).join('.')}` : ''
      reason = `returned value does not match the declared \`returns\` schema${at}: ${issue?.message ?? 'invalid value'}`
    } catch (err) {
      reason = `\`returns\` validation threw: ${err instanceof Error ? err.message : String(err)}`
    }
    onError(`⚠ programmatic field ${resolverKey(def.schema, def.field)} failed: ${reason}`)
    return { value: def.fallback ?? null, failed: true }
  }

  // Resolves one field for every record; values align to `records`. Never rejects.
  // Per-item resolver calls run through `limit`; pass one limiter to several
  // calls to share a single in-flight cap across them.
  async function resolveField(
    schema: string,
    field: string,
    records: readonly Record<string, unknown>[],
    mode: 'item' | 'list',
    limit: Limiter = createLimiter(LIST_CONCURRENCY),
  ): Promise<unknown[]> {
    const def = definition(schema, field)
    const out: unknown[] = new Array(records.length).fill(null)
    if (!def) return out
    const fallback = def.fallback ?? null
    const name = resolverKey(def.schema, def.field)

    const keys = records.map((r) => cacheKey(def, r))
    const misses: number[] = []
    const now = Date.now()
    for (let i = 0; i < records.length; i++) {
      const key = keys[i]
      const hit = key && maxEntries > 0 ? cache.get(key) : undefined
      if (hit && hit.expires > now) {
        out[i] = hit.value
        cache.delete(key!)
        cache.set(key!, hit)
      } else misses.push(i)
    }
    if (misses.length === 0) return out

    const store = (i: number, value: unknown): void => {
      const key = keys[i]
      // A ttl that isn't above 0 (including NaN) can never be a hit; storing
      // it would only evict other fields' live entries.
      if (!key || !def.cache || !(def.cache.ttl > 0) || maxEntries === 0) return
      cache.delete(key)
      cache.set(key, { value, expires: Date.now() + def.cache.ttl * 1000 })
      while (cache.size > maxEntries) {
        const oldest = cache.keys().next().value
        if (oldest === undefined) break
        cache.delete(oldest)
      }
    }

    const batch = def.batch
    if (batch && (mode === 'list' || !def.resolve)) {
      const missRecords = misses.map((i) => records[i]!)
      let upstream: readonly unknown[]
      try {
        const result = await withTimeout(
          Promise.resolve(batch.fetch(missRecords)),
          def.timeout ?? DEFAULT_TIMEOUT_MS,
        )
        if (!Array.isArray(result)) throw new Error('batch fetch did not return an array')
        upstream = result
      } catch (err) {
        onError(
          `⚠ programmatic field ${name} batch fetch failed for ${misses.length} record(s): ${err instanceof Error ? err.message : String(err)}`,
        )
        for (const i of misses) out[i] = fallback
        return out
      }
      const index = new Map<string, Record<string, unknown>>()
      for (const entry of upstream) {
        if (typeof entry !== 'object' || entry === null) continue
        const k = (entry as Record<string, unknown>)[batch.match.key]
        if (k === null || k === undefined) continue
        const ks = String(k)
        if (!index.has(ks)) index.set(ks, entry as Record<string, unknown>)
      }
      // Each map call runs through `limit`, like per-item resolvers: an async
      // map that calls a second upstream must not fan out unbounded.
      await Promise.all(
        misses.map((i) => limit(async () => {
          const record = records[i]!
          const mv = record[batch.match.field]
          const hit = mv === null || mv === undefined ? undefined : index.get(String(mv))
          if (!hit) {
            out[i] = fallback
            return
          }
          let value: unknown = hit
          if (batch.map) {
            try {
              const mapped = await withTimeout(
                Promise.resolve(batch.map(hit, buildContext(record))),
                def.timeout ?? DEFAULT_TIMEOUT_MS,
              )
              value = mapped === undefined ? null : mapped
            } catch (err) {
              onError(
                `⚠ programmatic field ${name} failed: ${err instanceof Error ? err.message : String(err)}`,
              )
              out[i] = fallback
              return
            }
          }
          const checked = await validate(def, value)
          out[i] = checked.value
          if (!checked.failed) store(i, checked.value)
        })),
      )
      return out
    }

    await Promise.all(
      misses.map((i) =>
        limit(async () => {
          const ran = await runOne(def, records[i]!, onError)
          if (ran.failed) {
            out[i] = ran.value
            return
          }
          const checked = await validate(def, ran.value)
          out[i] = checked.value
          if (!checked.failed) store(i, checked.value)
        }),
      ),
    )
    return out
  }

  async function resolveItem(
    schema: string,
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const defs = bySchema.get(schema)
    if (!defs || defs.length === 0) return { ...row }
    const out: Record<string, unknown> = { ...row }
    await Promise.all(
      defs.map(async (def) => {
        out[def.field] = (await resolveField(schema, def.field, [row], 'item'))[0]
      }),
    )
    return out
  }

  async function resolveList(
    schema: string,
    rows: Record<string, unknown>[],
  ): Promise<Record<string, unknown>[]> {
    const defs = (bySchema.get(schema) ?? []).filter((d) => d.on_list === true)
    const out = rows.map((r) => ({ ...r }))
    if (defs.length === 0) return out
    // One cap for the whole list: every per-item field shares these 10 slots.
    const limit = createLimiter(LIST_CONCURRENCY)
    await Promise.all(
      defs.map(async (def) => {
        const values = await resolveField(schema, def.field, rows, 'list', limit)
        for (let i = 0; i < out.length; i++) out[i]![def.field] = values[i]
      }),
    )
    return out
  }

  function hasSchema(schema: string): boolean {
    return bySchema.has(schema)
  }

  return { resolveItem, resolveList, resolveField, definition, hasSchema }
}

export type ProgrammaticResolver = ReturnType<typeof createProgrammaticResolver>
