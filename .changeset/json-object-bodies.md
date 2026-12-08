---
'@bobbykim/manguito-cms-api': patch
---

Admin routes no longer answer 500 to a JSON body that isn't an object. A body of `null` on the user, login and media routes, or malformed JSON on the content and taxonomy writes, now gets `422 VALIDATION_ERROR` (login and change-password keep their `401 INVALID_CREDENTIALS`). A taxonomy `POST` with a body of `null` no longer creates an empty term, and a user `PATCH` whose body isn't a JSON object is refused instead of saving nothing.
