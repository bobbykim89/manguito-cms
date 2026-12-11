---
'@bobbykim/manguito-cms-core': minor
'@bobbykim/manguito-cms-db': minor
'@bobbykim/manguito-cms-api': minor
'@bobbykim/manguito-cms-admin': minor
'@bobbykim/manguito-cms-cli': minor
'@bobbykim/create-manguito': minor
---

Require Node.js 24 or later. Every package's `engines.node` is now `>=24.0.0`, and projects that `npm create @bobbykim/manguito` scaffolds require Node 24 too, with `@types/node` `^24.0.0`. Node 22 leaves long-term support in April 2027.

**Breaking:** on Node 22, npm warns that the packages don't support your Node version, and it refuses to install them if you set `engine-strict`. Upgrade to Node 24 first, ideally to 24.24.0 or later, which carries the December 9, 2026 security fixes. In an existing scaffolded project, also raise `engines.node` and `@types/node` in your `package.json`.
