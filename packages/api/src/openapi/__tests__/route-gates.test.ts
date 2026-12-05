import { describe, it, expect } from 'vitest'
import { Hono } from 'hono'
import type { Context, MiddlewareHandler } from 'hono'
import { createPermissionMiddleware } from '../../middleware/permission'
import { createHierarchyMiddleware } from '../../middleware/hierarchy'
import type { RolesRegistry } from '../../auth/registry'
import { routeGates } from '../route-gates'

const REGISTRY: RolesRegistry = {
  admin: {
    name: 'admin', label: 'Admin', is_system: true, hierarchy_level: 0,
    permissions: ['users:read', 'users:create', 'users:edit'],
  },
}

const requirePermission = createPermissionMiddleware(REGISTRY)
const requireHierarchy = createHierarchyMiddleware(REGISTRY, async () => null)

const h = (c: Context) => c.json({ ok: true })
const mw: MiddlewareHandler = async (_c, next) => {
  await next()
}

describe('routeGates', () => {
  it("reads each route's gate permission from its registration", () => {
    const app = new Hono()
    app.get('/a', requirePermission('users:read'), h)
    app.post('/a', requirePermission('users:create'), h)
    app.get('/open', h)
    const gates = routeGates(app.routes)
    // MUTATION: make gateOf return a constant permission. The users:create row then fails.
    expect(gates.get('GET /a')).toEqual({ permission: 'users:read', hierarchy: false })
    expect(gates.get('POST /a')).toEqual({ permission: 'users:create', hierarchy: false })
    expect(gates.get('GET /open')).toEqual({ permission: null, hierarchy: false })
  })

  it('flags hierarchy checks and ignores app.use / app.all entries', () => {
    const app = new Hono()
    app.use('/admin/*', mw)
    app.all('/graphql', h)
    app.patch('/u/:id', requirePermission('users:edit'), requireHierarchy(), h)
    const gates = routeGates(app.routes)
    // MUTATION: keep ALL entries in routeGates. The ALL key assertion then fails.
    expect(gates.get('PATCH /u/:id')).toEqual({ permission: 'users:edit', hierarchy: true })
    expect([...gates.keys()].some((k) => k.startsWith('ALL '))).toBe(false)
  })

  it('throws when one route carries two different permissions', () => {
    const app = new Hono()
    app.get('/x', requirePermission('users:read'), requirePermission('users:edit'), h)
    // MUTATION: take the first permission without checking for a conflict. No throw occurs.
    expect(() => routeGates(app.routes)).toThrow(/users:read.*users:edit/)
  })
})
