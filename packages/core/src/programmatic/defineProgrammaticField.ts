// Public primitive: authors declare a programmatic field's binding + behavior
// and its resolver in one call. Framework-agnostic — no downstream imports.

import type { z } from 'zod'

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

// The schemas a project's programmatic fields can bind to, keyed by registry
// name ('content--blog_post'). Empty here; the CLI-generated
// manguito-env.d.ts augments it with each schema's record, programmatic
// field names and matchable field names. While it is empty every type below
// is the untyped form (any schema, any field, `ctx.get` returns unknown).
//
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- augmented by the generated manguito-env.d.ts
export interface ManguitoSchemas {}

// A resolved media field as a resolver reads it: the public API's media
// object (publicMediaSchema in api's openapi/field-schemas.ts, pinned by a type
// test there), which carries no reference_count. Timestamps reach a resolver as Postgres text
// ("2026-12-14 18:26:02.434881"), not ISO strings.
export type MediaValue = {
  id: string
  type: 'image' | 'video' | 'file'
  url: string
  mime_type: string
  alt: string | null
  file_size: number
  width: number | null
  height: number | null
  duration: number | null
  created_at: string
  updated_at: string
}

type UntypedRecord = Record<string, unknown>

// `schema` accepts the generated names once there are any, any string before.
type SchemaName = [keyof ManguitoSchemas] extends [never]
  ? string
  : keyof ManguitoSchemas & string

// Per-schema lookups. A name that is not a generated key (always the case
// while the interface is empty) gets the untyped form.
type RecordOf<N extends string> = N extends keyof ManguitoSchemas
  ? ManguitoSchemas[N] extends { record: infer R extends object }
    ? R
    : UntypedRecord
  : UntypedRecord
type ProgrammaticOf<N extends string> = N extends keyof ManguitoSchemas
  ? ManguitoSchemas[N] extends { programmatic: infer P extends string }
    ? P
    : string
  : string
type MatchableOf<N extends string> = N extends keyof ManguitoSchemas
  ? ManguitoSchemas[N] extends { matchable: infer M extends string }
    ? M
    : string
  : string

// Same-row read context. `get` is synchronous — the record is already loaded
// before any resolver runs, so there is no I/O behind it. A string-indexed
// record (the default) keeps the untyped signature; a generated record types
// `get` by its keys.
export type ResolverContext<R extends object = UntypedRecord> = string extends keyof R
  ? {
      get(fieldName: string): unknown
      readonly record: Readonly<R>
    }
  : {
      get<K extends keyof R & string>(fieldName: K): R[K]
      readonly record: Readonly<R>
    }

export type BatchRecord<R extends object = UntypedRecord> = Readonly<R>

export type Resolver<T = JsonValue, R extends object = UntypedRecord> = (
  ctx: ResolverContext<R>,
) => T | null | Promise<T | null>

export type BatchOptions<T, N extends string = string> = {
  fetch: (
    records: readonly BatchRecord<RecordOf<N>>[],
  ) => readonly unknown[] | Promise<readonly unknown[]>
  match: { field: MatchableOf<N>; key: string }
  map?: (
    upstream: Record<string, unknown>,
    ctx: ResolverContext<RecordOf<N>>,
  ) => T | null | Promise<T | null>
}

export type ProgrammaticFieldOptions<T = JsonValue, N extends string = string> = {
  schema: N
  field: ProgrammaticOf<N>
  cache?: { ttl: number }
  on_list?: boolean
  fallback?: T | null
  timeout?: number
  returns?: z.ZodType<T>
  batch?: BatchOptions<T, N>
}

// Stored, non-generic form every other package reads.
export type ProgrammaticFieldDefinition = Omit<
  ProgrammaticFieldOptions<unknown>,
  'returns' | 'batch'
> & {
  readonly __manguito_programmatic: true
  returns?: z.ZodType
  batch?: BatchOptions<unknown>
  resolve?: Resolver<unknown>
}

export function programmaticField<N extends SchemaName>(
  options: ProgrammaticFieldOptions<JsonValue, N> & { returns?: undefined },
  resolve: Resolver<JsonValue, RecordOf<N>>,
): ProgrammaticFieldDefinition
export function programmaticField<N extends SchemaName>(
  options: ProgrammaticFieldOptions<JsonValue, N> & {
    returns?: undefined
    batch: BatchOptions<JsonValue, N>
  },
  resolve?: Resolver<JsonValue, RecordOf<N>>,
): ProgrammaticFieldDefinition
export function programmaticField<N extends SchemaName, S extends z.ZodType>(
  options: ProgrammaticFieldOptions<z.output<S>, N> & {
    returns: S
    batch: BatchOptions<z.output<S>, N>
  },
  resolve?: Resolver<z.output<S>, RecordOf<N>>,
): ProgrammaticFieldDefinition
export function programmaticField<N extends SchemaName, S extends z.ZodType>(
  options: ProgrammaticFieldOptions<z.output<S>, N> & { returns: S },
  resolve: Resolver<z.output<S>, RecordOf<N>>,
): ProgrammaticFieldDefinition
// The implementation takes any resolver (`ctx: never`) so the typed overloads
// stay compatible with it. The stored definition drops the schema typing: api
// calls `resolve` with the row's record, which is what the typed ctx describes.
export function programmaticField(
  options: ProgrammaticFieldOptions<unknown>,
  resolve?: (ctx: never) => unknown,
): ProgrammaticFieldDefinition {
  return {
    ...options,
    ...(resolve === undefined ? {} : { resolve: resolve as Resolver<unknown> }),
    __manguito_programmatic: true,
  }
}
