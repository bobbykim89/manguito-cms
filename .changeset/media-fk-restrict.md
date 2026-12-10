---
'@bobbykim/manguito-cms-core': minor
'@bobbykim/manguito-cms-api': patch
---

**Breaking:** every media field's foreign key (`image`, `video`, `file`) is now `ON DELETE RESTRICT`; it was `SET NULL`. Run `manguito migrate` to apply it. The database now refuses to delete media that content still holds. Before, a save that added an image just after the media delete route's in-use check lost the image when the delete went through, and a required media field turned the same race into a 500. `DELETE /admin/api/media/:id` answers 409 `MEDIA_IN_USE` in that case too. Media held only by paragraph rows no item reaches (their item is gone, or their field was removed from the type) is still deleted: the delete clears it from those rows, as `SET NULL` did, or removes a row whose required media column holds it. The route now removes the media row before its file in storage, so a refused delete keeps the file. If storage then fails to remove the file, the delete still succeeds and the leftover file is logged; the route no longer answers 502 `STORAGE_ERROR`.
