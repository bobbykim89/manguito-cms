---
'@bobbykim/manguito-cms-core': minor
'@bobbykim/manguito-cms-api': patch
'@bobbykim/manguito-cms-cli': patch
---

`manguito createsuperuser`, the first-run admin prompt in `manguito dev`, and `manguito users promote` / `demote` now trim and lowercase the email, as the API does. A superuser created as `Admin@Example.com` used to be stored as typed: they couldn't log in, and the API's duplicate-email check didn't catch them. Core exports `normalizeEmail`, the one rule the API and the CLI now share.

Login, the CLI's user lookups and `createsuperuser`'s duplicate check now match stored emails case-insensitively, so a superuser an older CLI stored as typed can log in and is still found. The first-run admin prompt in `manguito dev` now checks the email's format and refuses one another user already has, as `createsuperuser` does, instead of crashing on the database's unique constraint.
