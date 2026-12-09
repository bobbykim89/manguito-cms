---
'@bobbykim/manguito-cms-admin': patch
---

A user page that can't load its user (for example, a deleted user opened by URL, or an unreachable server) now shows the error and a link back to the user list, instead of an empty edit form whose Save, Reset password and Delete all fail.

The admin API client no longer rejects when the server is unreachable or answers with something other than the `{ ok }` envelope. It returns `NETWORK_ERROR` or `BAD_RESPONSE` instead, so pages show the error rather than hanging on a spinner or a "Saving…" button. Only a 401 from the refresh route logs the user out now; an unreachable server or a 5xx keeps the session.

Logging out when the request fails now keeps you logged in and says so, instead of showing the login page while the session cookies stay valid. Bulk media delete removes only the items the server deleted, keeps the rest selected, and reports how many failed.
