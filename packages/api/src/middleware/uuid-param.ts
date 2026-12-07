import type { MiddlewareHandler } from 'hono'
import { isUuid } from '../uuid.js'

// Refuses an :id that isn't a uuid before anything reaches the database, where
// the uuid cast would fail and surface as 500. The answer is the route's own
// not-found response: a malformed id names no row, just like an unknown one.
export function requireUuidParam(notFoundMessage: string): MiddlewareHandler {
  return async function uuidParam(c, next) {
    if (!isUuid(c.req.param('id'))) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: notFoundMessage } }, 404)
    }
    await next()
  }
}
