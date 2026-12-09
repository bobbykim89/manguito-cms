---
'@bobbykim/manguito-cms-api': patch
---

Two overlapping saves of one item's many-to-many field no longer leave links from both saves. Each save now replaces the links in one transaction and holds a lock on that item's links while it does, so the item ends with the list from whichever save finished last. On Neon's HTTP driver the save goes as one batch, which Neon runs as a single transaction.
