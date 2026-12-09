---
'@bobbykim/manguito-cms-api': patch
---

Admin content and taxonomy lists now refuse a non-empty `include` with a message that says where the relations are: "Admin lists return stored rows and don't expand relations. Get the item from /admin/api/content/{type}/{id} for its paragraphs and references." Before, a list that had rows refused every relation name as "not a valid relation field", while an empty list accepted it. The error code is still `INVALID_INCLUDE_FIELD`.

A list row stays the item's stored row: paragraph and many-to-many fields are left out, and media and one-to-one references stay ids. That is now recorded as intended in the api glossary.
