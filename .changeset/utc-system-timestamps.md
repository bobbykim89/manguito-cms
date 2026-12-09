---
'@bobbykim/manguito-cms-api': patch
---

`created_at` and `updated_at` written by the content and media repositories and by paragraph rows now use the database's `now()`, the same clock as the columns' defaults. Before, they were sent as a JS `Date`, which node-postgres sends as the server's local time, and the `timestamp` column dropped the offset. A server outside UTC therefore stored its own wall clock, hours away from rows the database stamped itself. Servers running in UTC, such as AWS Lambda, were not affected. Rows already written on a server outside UTC keep their old values.
