---
'@bobbykim/manguito-cms-api': patch
---

Count the media a save stored even when it fails partway. Each paragraph field and many-to-many field is saved in its own transaction. When a later field failed, the item row and the fields already saved stayed stored, but none of their media count changes were applied, so an image an item showed could stay counted as unused. The media those stored parts added are now counted before the error is returned. Their removals are still skipped on a failed save, so a failed save never lowers a count, though it can leave one too high.
