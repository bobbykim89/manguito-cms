---
'@bobbykim/manguito-cms-core': minor
---

`StorageAdapter` gains an optional `keyFromUrl(url)`, which returns the storage key inside an address the adapter produced, or `null`. `CreateMediaInput` gains an optional `storage_key`. Both support media addresses being built from storage keys when media is read.
