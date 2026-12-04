import type { RouterRoute } from 'hono/types'
import type { Permission } from '@bobbykim/manguito-cms-core'
import { gateOf } from '../middleware/permission.js'
import { isHierarchyCheck } from '../middleware/hierarchy.js'

export type RouteGate = { permission: Permission | null; hierarchy: boolean }

export function routeKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`
}

export function routeGates(routes: readonly RouterRoute[]): Map<string, RouteGate> {
  const gates = new Map<string, RouteGate>()
  for (const route of routes) {
    if (route.method === 'ALL') continue
    const key = routeKey(route.method, route.path)
    const gate = gates.get(key) ?? { permission: null, hierarchy: false }
    const permission = gateOf(route.handler)
    if (permission !== undefined) {
      if (gate.permission !== null && gate.permission !== permission) {
        throw new Error(
          `Route ${key} has two different permission gates: "${gate.permission}" and "${permission}"`,
        )
      }
      gate.permission = permission
    }
    if (isHierarchyCheck(route.handler)) gate.hierarchy = true
    gates.set(key, gate)
  }
  return gates
}
