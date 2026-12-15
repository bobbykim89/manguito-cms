---
'@bobbykim/manguito-cms-cli': patch
---

`manguito migrate`, `manguito migrate --dry-run` and `manguito dev` now stop with drizzle-kit's error and exit 1 when drizzle-kit prints an error and exits 0, for example when the generated Drizzle schema doesn't compile. Before, `migrate` reported "No new migration files generated" and `dev` started on a database that didn't match the schema. A `dev` schema reload prints the error and keeps serving the last good schema.
