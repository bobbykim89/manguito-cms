---
'@bobbykim/manguito-cms-api': patch
---

Two overlapping saves of one item's paragraph field no longer leave paragraphs from both saves, or release the old paragraphs' media twice. Each save now replaces the field's paragraphs, nested ones included, in one transaction and holds a lock on that field while it does. The media it reports as removed are the ones its own delete removed. Deleting an item's paragraphs takes the same lock, so a save that overlaps the delete can't leave nested paragraphs without their parent. If a paragraph insert fails, the field keeps its old paragraphs instead of losing them.
