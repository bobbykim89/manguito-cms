---
'@bobbykim/manguito-cms-admin': patch
---

The user page in the admin panel is now read-only for any user whose role doesn't rank below yours, not only for your own account. Save, Reset password and Delete always failed with 403 there; the page now says who can change the account instead.
