---
'@bobbykim/manguito-cms-admin': patch
'@bobbykim/manguito-cms-api': patch
---

The admin panel now reads `created_at` and `updated_at` as UTC. The API serves them as Postgres timestamp text with no zone, and `new Date(text)` read that as the browser's local time, so a browser outside UTC showed them shifted by its offset. The user list, content and taxonomy lists, and media detail page are fixed.

The OpenAPI documents and GraphQL's `DateTime` description now say these timestamps are UTC. GraphQL's description no longer claims ISO 8601 for values it serves as Postgres text. Date field values keep their plain description, since they hold whatever the client stored. No response format changes.

These timestamps are stamped in UTC whatever the database's time zone (see the change to the timestamp defaults in this release). Rows a database set to a local zone wrote before the upgrade keep that zone's time, and the admin shows them shifted by its offset.
