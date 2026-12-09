---
'@bobbykim/manguito-cms-api': patch
---

Editing a user no longer logs them out unless their role actually changes. The admin panel sends the user's current role with every save, so fixing a user's email used to revoke all their sessions.
