---
'@bobbykim/manguito-cms-api': patch
---

Fix two gaps in editing a user through `PATCH /admin/api/users/:id`.

- **The role check now covers the user's current role.** When a request gave the user a new role, the hierarchy check compared the acting user only with that new role. A manager could demote an admin, and an admin could demote themselves by writing their own id in upper case. Now the acting user must outrank both the user's current role and the role the request gives them. An admin can therefore no longer change another admin's role, which is the documented rule; editing an admin without changing the role was already refused.
- **An empty email is refused.** An email that is empty, whitespace or not a string now gets `422 VALIDATION_ERROR` instead of being saved as `''`. The admin OpenAPI document lists the 422.
