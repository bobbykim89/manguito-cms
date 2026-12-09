---
'@bobbykim/manguito-cms-admin': patch
'@bobbykim/manguito-cms-api': patch
---

The admin panel now reads `created_at` and `updated_at` as UTC. The API serves them as Postgres timestamp text with no zone, and `new Date(text)` read that as the browser's local time, so a browser outside UTC showed them shifted by its offset. The user list, content and taxonomy lists, and media detail page are fixed.

The OpenAPI documents and GraphQL's `DateTime` description now say these timestamps are UTC. GraphQL's description no longer claims ISO 8601 for values it serves as Postgres text. Date field values keep their plain description, since they hold whatever the client stored. No response format changes.

These timestamps come from the database's `now()`, so the database's time zone must be UTC. That is the default on Neon and the official Postgres images. A self-hosted Postgres set to a local zone needs `ALTER DATABASE … SET timezone = 'UTC'` (see docs/configuration.md). Until then, and for rows written before that change, the admin shows its timestamps shifted by the zone's offset.
