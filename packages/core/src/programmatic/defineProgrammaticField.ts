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

// Same-row read context. `get` is synchronous — the record is already loaded
// before any resolver runs, so there is no I/O behind it.
export type ResolverContext = {
  get(fieldName: string): unknown
  readonly record: Readonly<Record<string, unknown>>
}

export type BatchRecord = Readonly<Record<string, unknown>>

export type Resolver<T = JsonValue> = (
  ctx: ResolverContext,
) => T | null | Promise<T | null>

export type BatchOptions<T> = {
  fetch: (
    records: readonly BatchRecord[],
  ) => readonly unknown[] | Promise<readonly unknown[]>
  match: { field: string; key: string }
  map?: (
    upstream: Record<string, unknown>,
    ctx: ResolverContext,
  ) => T | null | Promise<T | null>
}

export type ProgrammaticFieldOptions<T = JsonValue> = {
  schema: string
  field: string
  cache?: { ttl: number }
  on_list?: boolean
  fallback?: T | null
  timeout?: number
  returns?: z.ZodType<T>
  batch?: BatchOptions<T>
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

export function programmaticField(
  options: ProgrammaticFieldOptions & { returns?: undefined },
  resolve: Resolver,
): ProgrammaticFieldDefinition
export function programmaticField(
  options: ProgrammaticFieldOptions & {
    returns?: undefined
    batch: BatchOptions<JsonValue>
  },
  resolve?: Resolver,
): ProgrammaticFieldDefinition
export function programmaticField<S extends z.ZodType>(
  options: ProgrammaticFieldOptions<z.output<S>> & {
    returns: S
    batch: BatchOptions<z.output<S>>
  },
  resolve?: Resolver<z.output<S>>,
): ProgrammaticFieldDefinition
export function programmaticField<S extends z.ZodType>(
  options: ProgrammaticFieldOptions<z.output<S>> & { returns: S },
  resolve: Resolver<z.output<S>>,
): ProgrammaticFieldDefinition
export function programmaticField(
  options: ProgrammaticFieldOptions<unknown>,
  resolve?: Resolver<unknown>,
): ProgrammaticFieldDefinition {
  return {
    ...options,
    ...(resolve === undefined ? {} : { resolve }),
    __manguito_programmatic: true,
  }
}
