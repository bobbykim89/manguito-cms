---
'@bobbykim/manguito-cms-api': patch
---

GraphQL: a single-item query keeps its per-item programmatic resolver when a list query in the same request selects the same field. Before this fix, the single item ran in list mode through `batch.fetch`.
