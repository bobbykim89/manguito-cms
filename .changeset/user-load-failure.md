---
'@bobbykim/manguito-cms-admin': patch
---

A user page that can't load its user (for example, a deleted user opened by URL, or an unreachable server) now shows the error and a link back to the user list, instead of an empty edit form whose Save, Reset password and Delete all fail.

The admin API client no longer rejects when the server is unreachable or answers with something other than JSON. It returns `NETWORK_ERROR` or `BAD_RESPONSE` instead, so pages show the error rather than hanging on a spinner or a "Saving…" button. A refresh request that can't reach the server no longer logs the user out.
