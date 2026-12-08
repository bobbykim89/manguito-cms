import type { MiddlewareHandler } from 'hono'
import type { RolesRegistry } from '../auth/registry.js'

type AuthUser = { role: string }

const HIERARCHY_CHECK = Symbol('manguito.hierarchyCheck')

type TaggedHandler = MiddlewareHandler & { [HIERARCHY_CHECK]?: true }

export function isHierarchyCheck(handler: unknown): boolean {
  return typeof handler === 'function' && (handler as TaggedHandler)[HIERARCHY_CHECK] === true
}

export function createHierarchyMiddleware(
  registry: RolesRegistry,
  getUserRole: (id: string) => Promise<string | null>,
) {
  return function requireHierarchy(): MiddlewareHandler {
    const handler: TaggedHandler = async (c, next) => {
      const user = c.get('user') as AuthUser | undefined
      const actingRole = user ? registry[user.role] : undefined

      if (!actingRole) {
        return c.json(
          {
            ok: false,
            error: { code: 'INSUFFICIENT_PRIVILEGE', message: 'Insufficient privilege' },
          },
          403,
        )
      }

      const method = c.req.method
      const targetId = c.req.param('id') as string | undefined

      // Every role the acting user must outrank: the role being given, and on an
      // existing user also the role they hold now, so a lower rank can neither
      // grant a role above itself nor demote someone above it.
      const roleNames: string[] = []

      if (method === 'POST' && !targetId) {
        // POST /admin/api/users — create; role must be in request body
        let body: { role?: unknown } = {}
        try {
          body = await c.req.json<{ role?: unknown }>()
        } catch {
          // malformed body — role is absent, treated as INVALID_ROLE below
        }
        if (typeof body.role !== 'string' || !body.role) {
          return c.json(
            {
              ok: false,
              error: { code: 'INVALID_ROLE', message: 'Request body must include a valid role' },
            },
            400,
          )
        }
        roleNames.push(body.role)
      } else if (targetId) {
        // PATCH, DELETE or reset-password on /admin/api/users/:id
        const currentRole = await getUserRole(targetId)
        // Target user not found — let the route handler return 404
        if (currentRole === null) return next()

        let requestedRole: string | undefined
        if (method === 'PATCH') {
          try {
            const body = await c.req.json<{ role?: unknown }>()
            if (typeof body.role === 'string') requestedRole = body.role
          } catch {
            // no JSON body — only the current role applies
          }
        }

        // A current role dropped from roles.json grants nothing and has no rank
        // to weigh; moving the user to a known role is how it gets cleared.
        if (requestedRole === undefined || registry[currentRole]) roleNames.push(currentRole)
        if (requestedRole !== undefined) roleNames.push(requestedRole)
      }

      for (const roleName of roleNames) {
        const targetRole = registry[roleName]
        if (!targetRole) {
          return c.json(
            {
              ok: false,
              error: { code: 'INVALID_ROLE', message: `Role "${roleName}" is not valid` },
            },
            400,
          )
        }

        if (actingRole.hierarchy_level >= targetRole.hierarchy_level) {
          return c.json(
            {
              ok: false,
              error: { code: 'INSUFFICIENT_PRIVILEGE', message: 'Insufficient privilege' },
            },
            403,
          )
        }
      }

      await next()
    }
    handler[HIERARCHY_CHECK] = true
    return handler
  }
}
