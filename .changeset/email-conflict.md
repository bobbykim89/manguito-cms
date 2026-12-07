---
'@bobbykim/manguito-cms-api': patch
'@bobbykim/manguito-cms-core': patch
---

Creating a user with an email another user already has, or changing a user's email to one, now answers `409 EMAIL_CONFLICT` instead of `500 INTERNAL_ERROR`. Emails are compared case-insensitively. Core's `ErrorCode` gains `EMAIL_CONFLICT`, and the admin OpenAPI document lists it on `POST /admin/api/users` and `PATCH /admin/api/users/{id}`.
