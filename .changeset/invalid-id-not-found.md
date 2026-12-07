---
'@bobbykim/manguito-cms-api': patch
---

A request whose `:id` is not a UUID now gets the route's own `404 NOT_FOUND`, the same answer as an unknown id, on every `:id` route of the public and admin APIs. It used to fail inside the database and come back as `500 INTERNAL_ERROR`.
