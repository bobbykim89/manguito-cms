---
'@bobbykim/manguito-cms-admin': patch
---

The user and media detail pages now always load their item from the server, instead of showing the copy the list loaded. A user or media item deleted since the list loaded now shows not-found and is dropped from the list, instead of an edit form whose actions all fail. A user whose role changed elsewhere is shown with their current role.

Both pages also reload when only the id in the URL changes. A load, save, password reset or delete that answers after the page has moved to another id no longer changes that page: it updates the list and reports in a toast. A password reset that finishes after you left never shows its temporary password, and the toast says to reset again.
