// Which requests belong to the Hono app.
//
// `manguito dev` and the Node server `manguito build` generates both front two
// things: the Hono app (REST, admin API, GraphQL) and the admin SPA. Both ask
// this one predicate, so they can't drift apart. A backend path it misses does
// not 404 from the API: it reaches the SPA instead.
import { GRAPHQL_ROOT, isUnder } from '../paths.js'

/**
 * True when the request belongs to the Hono app rather than the admin SPA.
 *
 * @param url      Request URL or path, which may carry a query string.
 * @param prefixes The normalized public API prefix (`normalizePrefix`, e.g.
 *   `/api`) and admin prefix (`normalizeAdminPrefix`, e.g. `/admin`). The
 *   admin API lives at `<adminPrefix>/api`.
 */
export function isBackendPath(url: string, prefixes: { apiPrefix: string; adminPrefix: string }): boolean {
  const path = url.split('?')[0] ?? ''
  return (
    isUnder(path, prefixes.apiPrefix) ||
    isUnder(path, `${prefixes.adminPrefix}/api`) ||
    isUnder(path, GRAPHQL_ROOT)
  )
}

/**
 * True when the request is for the admin panel: the admin prefix itself, or a
 * path under it as whole segments. `/administrator` is not under `/admin`.
 *
 * @param url         Request URL or path, which may carry a query string.
 * @param adminPrefix The normalized admin prefix (`normalizeAdminPrefix`).
 */
export function isAdminPanelPath(url: string, adminPrefix: string): boolean {
  return isUnder(url.split('?')[0] ?? '', adminPrefix)
}
