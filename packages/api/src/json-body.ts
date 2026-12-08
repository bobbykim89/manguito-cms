import type { Context } from 'hono'

// The request's JSON body when it is an object, or null when it is missing,
// malformed, or JSON that isn't an object (null, an array, a string, a number).
// Routes read fields off the body, which throws on null and silently finds
// nothing on the rest, so each route answers null with its own body error.
export async function readJsonObject(c: Context): Promise<Record<string, unknown> | null> {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return null
  }
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null
}

// The 422 a route answers when the body it requires isn't a JSON object.
export function bodyNotAnObject(c: Context) {
  return c.json(
    { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Request body must be a JSON object.' } },
    422,
  )
}
