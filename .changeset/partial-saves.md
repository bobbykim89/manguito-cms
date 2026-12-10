---
'@bobbykim/manguito-cms-api': patch
---

A content or taxonomy create now stores the item, its paragraphs and its many-to-many links in one transaction. Before, each field was saved on its own after the item. When a later field failed, the item and the fields saved before it stayed stored while the request returned 500, so a retry failed on the slug the first attempt held, or created a duplicate. And while the fields were being saved, an item created as published could already be read without them. Now nothing is readable until the whole create has committed, and a create that fails stores nothing. Updates still save each field on its own, and keep what they saved when a later field fails.

An update that overlaps the item's deletion now answers 404. Before, it answered 200 even though nothing was kept, or 500 when a many-to-many link failed its foreign key, and could leave paragraph rows for the deleted item. If the item is gone by the time a paragraph field is saved, the save removes the rows it just inserted, in the same transaction.
