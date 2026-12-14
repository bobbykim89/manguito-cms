import DataLoader from 'dataloader'
import type { ProgrammaticResolver } from '../programmatic/resolve.js'

export type ProgrammaticWarning = {
  code: 'PROGRAMMATIC_NOT_ON_LIST'
  message: string
  field: string
}

export type ProgrammaticState = {
  // Rows returned by a single-item root query (post(slug:), a singleton, a
  // taxonomy by id). Only these resolve a field without `on_list`. The record
  // built from such a row is added too, so the loader can tell a lone
  // single-item load (mode 'item') from a one-row list (mode 'list').
  singleRoots: WeakSet<object>
  // Parent row → the labelled, media-enriched record a resolver reads. Built
  // once per parent however many programmatic fields are selected on it.
  records: WeakMap<object, Promise<Record<string, unknown>>>
  // One DataLoader per (type, field): every record loaded in the same tick
  // reaches the resolver together, so a batch field makes one `fetch` per
  // nesting level and a per-item field shares one bounded pool.
  load(typeName: string, field: string, record: Record<string, unknown>): Promise<unknown>
  // Dedupes by `field`: one warning per (type, field) per response.
  warn(warning: ProgrammaticWarning): void
  warnings(): ProgrammaticWarning[]
}

type ProgrammaticRecord = Record<string, unknown>

// One state per request (see handler.ts's context factory).
export function createProgrammaticState(resolver: ProgrammaticResolver): ProgrammaticState {
  const singleRoots = new WeakSet<object>()
  const records = new WeakMap<object, Promise<ProgrammaticRecord>>()
  const loaders = new Map<string, DataLoader<ProgrammaticRecord, unknown>>()
  const warned = new Map<string, ProgrammaticWarning>()

  function loaderFor(typeName: string, field: string): DataLoader<ProgrammaticRecord, unknown> {
    const key = `${typeName}::${field}`
    let dl = loaders.get(key)
    if (!dl) {
      dl = new DataLoader<ProgrammaticRecord, unknown>(
        (keys) =>
          resolver.resolveField(
            typeName,
            field,
            keys,
            keys.length === 1 && singleRoots.has(keys[0]!) ? 'item' : 'list'
          ),
        // Records are fresh objects per parent, so a cache keyed on them never
        // hits; two rows with the same id are two keys in one batch.
        { cache: false }
      )
      loaders.set(key, dl)
    }
    return dl
  }

  return {
    singleRoots,
    records,
    load: (typeName, field, record) => loaderFor(typeName, field).load(record),
    warn: (warning) => {
      if (!warned.has(warning.field)) warned.set(warning.field, warning)
    },
    warnings: () => [...warned.values()],
  }
}
