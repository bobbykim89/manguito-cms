---
'@bobbykim/manguito-cms-api': patch
---

A content or taxonomy create that fails partway no longer leaves a half-saved item behind. Each paragraph and many-to-many field is saved in its own transaction, so when a later field failed, the item and the fields saved before it stayed stored while the request returned 500: retrying then failed on the slug the first attempt held, or created a duplicate. The create now removes what it stored before returning the error, so a retry starts clean, unless another request has saved to the new item in the meantime: that save is kept. Updates that fail partway still keep what they saved.

A save that overlaps the item's deletion no longer stores paragraphs for the deleted item. If the item is gone by the time a paragraph field is saved, the save removes the rows it just inserted in the same transaction.
