---
'@bobbykim/manguito-cms-core': minor
'@bobbykim/manguito-cms-api': patch
'@bobbykim/manguito-cms-cli': patch
---

Creating or editing a user through the API now refuses a malformed email with `422 VALIDATION_ERROR`, as `manguito createsuperuser` and `manguito dev` already did. A user whose stored email predates the check can still be edited while their email is sent back unchanged. Core exports `isValidEmail`, the one format check the API and the CLI now share.
