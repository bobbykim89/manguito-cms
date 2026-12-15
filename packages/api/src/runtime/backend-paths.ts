// Which requests belong to the Hono app.
//
// `manguito dev` and the Node server `manguito build` generates both front two
// things: the Hono app (REST, admin API, GraphQL) and the admin SPA. Both ask
// this one predicate, so they can't drift apart. A backend path it misses does
// not 404 from the API: it reaches the SPA instead.

/** The admin API. Fixed, independent of `api.prefix`. */
const ADMIN_API = '/admin/api'

/** GraphQL is mounted outside `api.prefix`: `/graphql`, and `/graphql/<version>` per live version. */
const GRAPHQL = '/graphql'

/** True when `path` is `prefix` itself or lies under it as whole segments. */
function isUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

/**
 * True when the request belongs to the Hono app rather than the admin SPA.
 *
 * @param url       Request URL or path, which may carry a query string.
 * @param apiPrefix The normalized public API prefix (`normalizePrefix`), e.g. `/api`.
 */
export function isBackendPath(url: string, apiPrefix: string): boolean {
  const path = url.split('?')[0] ?? ''
  return isUnder(path, apiPrefix) || isUnder(path, ADMIN_API) || isUnder(path, GRAPHQL)
}
