---
'@bobbykim/manguito-cms-cli': patch
---

The generated `src/manguito-env.d.ts` types media fields as `MediaValue` instead of `MediaValue | Omit<MediaValue, 'reference_count'>`, since no public read carries the count any more.

**Upgrade note:** run `manguito types` (or start `manguito dev`) to regenerate the committed file. `manguito validate` fails while it is out of date.
