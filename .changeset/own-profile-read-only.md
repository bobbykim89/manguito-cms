---
'@bobbykim/manguito-cms-admin': patch
---

Your own user page in the admin panel is now read-only. Saving it always failed with 403, because the API lets only a higher-ranked user edit an account; the page now says so instead of offering a Save button.
