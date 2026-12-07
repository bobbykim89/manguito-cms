---
'@bobbykim/manguito-cms-api': patch
'@bobbykim/manguito-cms-core': patch
---

Creating a user with an email another user already has, or changing a user's email to one, now answers `409 EMAIL_CONFLICT` instead of `500 INTERNAL_ERROR`. The API lowercases emails before storing them, so an email that differs only in letter case from one the API stored conflicts too. Core's `ErrorCode` gains `EMAIL_CONFLICT`, and the admin OpenAPI document lists it on `POST /admin/api/users` and `PATCH /admin/api/users/{id}`.
