---
'@bobbykim/manguito-cms-api': patch
---

`created_at` and `updated_at` written by the content and media repositories and by paragraph rows now use the database's `now()`, the same clock as the columns' defaults. Before, they were sent as a JS `Date`, which node-postgres sends as the server's local time, and the `timestamp` column dropped the offset. A server outside UTC therefore stored its own wall clock, hours away from rows the database stamped itself.

Servers running in UTC, such as AWS Lambda, are not affected. On a server outside UTC, rows written before this release keep its local time. Until those values are corrected, sorting by `created_at` or `updated_at` interleaves them with newer rows, and the first edit of an older row can move its `updated_at` backwards.
