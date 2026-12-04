import type { MiddlewareHandler } from 'hono'
import type { Permission } from '@bobbykim/manguito-cms-core'
import type { RolesRegistry } from '../auth/registry.js'

export type AuthUser = { role: string }

const GATE = Symbol('manguito.permissionGate')

type GatedHandler = MiddlewareHandler & { [GATE]?: Permission }

export function gateOf(handler: unknown): Permission | undefined {
  return typeof handler === 'function' ? (handler as GatedHandler)[GATE] : undefined
}

export function createPermissionMiddleware(registry: RolesRegistry) {
  return function requirePermission(permission: Permission): MiddlewareHandler {
    const handler: GatedHandler = async (c, next) => {
      const user = c.get('user') as AuthUser | undefined
      const role = user ? registry[user.role] : undefined

      if (!role || !role.permissions.includes(permission)) {
        return c.json(
          {
            ok: false,
            error: { code: 'INSUFFICIENT_PERMISSION', message: 'Insufficient permission' },
          },
          403,
        )
      }

      await next()
    }
    handler[GATE] = permission
    return handler
  }
}
