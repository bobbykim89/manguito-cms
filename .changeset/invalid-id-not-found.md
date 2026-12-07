---
'@bobbykim/manguito-cms-api': patch
---

An `:id` that is not a UUID in its hyphenated form (`8-4-4-4-12` hex digits, any letter case) now gets the route's own `404 NOT_FOUND` on every `:id` route of the public and admin APIs, before any database query runs. It used to fail inside the database and come back as `500 INTERNAL_ERROR`. A GraphQL taxonomy lookup by such an id now returns `null` instead of an error.
