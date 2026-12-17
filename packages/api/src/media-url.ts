import type { StorageAdapter } from '@bobbykim/manguito-cms-core'

type StoredMedia = { url: string; storage_key?: string | null }

export type MediaUrlResolver = {
  /** The storage key for a media row: storage_key when saved, else the key
   *  inside its stored url, else null. */
  keyOf(row: StoredMedia): string | null
  /** The row as the api returns it: url rebuilt from keyOf when it gives a
   *  key, and storage_key never included. */
  present<T extends StoredMedia>(row: T): Omit<T, 'storage_key'>
}

// Media addresses are built from the storage key and the current adapter on
// every read (docs/adr/api/0016-media-url-built-on-read.md), so a changed
// public_url reaches every item at once. The stored url is the fallback for a
// row whose key can't be found.
export function createMediaUrlResolver(storage: StorageAdapter): MediaUrlResolver {
  function keyOf(row: StoredMedia): string | null {
    if (row.storage_key) return row.storage_key
    return storage.keyFromUrl ? storage.keyFromUrl(row.url) : null
  }

  return {
    keyOf,
    present<T extends StoredMedia>(row: T): Omit<T, 'storage_key'> {
      const { storage_key: _drop, ...rest } = row
      const key = keyOf(row)
      return (key === null ? rest : { ...rest, url: storage.getUrl(key) }) as Omit<T, 'storage_key'>
    },
  }
}
