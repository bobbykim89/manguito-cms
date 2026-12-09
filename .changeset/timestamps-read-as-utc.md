---
'@bobbykim/manguito-cms-admin': patch
'@bobbykim/manguito-cms-db': patch
'@bobbykim/manguito-cms-api': patch
---

The admin panel now reads `created_at` and `updated_at` as UTC. The API serves them as Postgres timestamp text with no zone, and `new Date(text)` read that as the browser's local time, so a browser outside UTC showed them shifted by its offset. The user list, content and taxonomy lists, and media detail page are fixed.

The Postgres adapter now sets every node-postgres connection to `TimeZone=UTC`, so `now()` and the timestamp columns' defaults store UTC even on a server configured with a local time zone. Neon's default is already UTC.

The OpenAPI documents now say that system timestamps are UTC. Date field values keep their plain description, since they hold whatever the client stored.
