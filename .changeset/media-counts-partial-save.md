---
'@bobbykim/manguito-cms-api': patch
---

Keep media reference counts right when a save fails partway. Each paragraph field and many-to-many field is saved in its own transaction. When a later field failed, the item row and the fields already saved stayed stored, but their media count changes were dropped. An image could then stay uncounted while an item showed it, or stay counted after nothing held it. The changes for everything already stored are now applied before the error is returned. Media that the failed field's old rows still hold keep their counts.
