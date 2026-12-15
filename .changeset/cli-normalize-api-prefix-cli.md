---
'@bobbykim/manguito-cms-cli': patch
---

`version:create`, `version:list`, `dev` and `build` now normalize `api.prefix` the way the server does. A config built without `createAPIAdapter`, such as one with `prefix: ''`, used to make the CLI print paths the server doesn't serve, and made `dev` and the built server send admin pages to the API.
