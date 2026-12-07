import { describe, it, expect, beforeAll } from 'vitest'
import {
  getTestDb,
  authenticatedRequest,
  seedRoleUsers,
  testParsedSchema,
} from '@bobbykim/manguito-cms-test-utils'
import { createTestApp } from '../../__tests__/test-app'
import { PAGINATION, parsePagination } from '../query-params'

let app: ReturnType<typeof createTestApp>

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  const db = await getTestDb()
  await seedRoleUsers(db)
  app = createTestApp(testParsedSchema, db)
})

describe('PAGINATION limits', () => {
  it('parsePagination enforces PAGINATION.MAX_PER_PAGE', () => {
    // MUTATION: hardcode a different literal limit in parsePagination instead of PAGINATION.MAX_PER_PAGE.
    expect(parsePagination('1', String(PAGINATION.MAX_PER_PAGE))).toEqual({
      ok: true,
      page: 1,
      per_page: PAGINATION.MAX_PER_PAGE,
    })
    expect(parsePagination('1', String(PAGINATION.MAX_PER_PAGE + 1))).toEqual({ ok: false })
    expect(parsePagination(undefined, undefined)).toEqual({
      ok: true,
      page: PAGINATION.DEFAULT_PAGE,
      per_page: PAGINATION.DEFAULT_PER_PAGE,
    })
  })

  it('the public and admin media lists refuse per_page above PAGINATION.MAX_PER_PAGE', async () => {
    // MUTATION: change PAGINATION.MAX_PER_PAGE to 50 while a media handler keeps its own literal 100.
    const routes: Array<[string, (qs: string) => Promise<Response>]> = [
      ['public media', (qs) => Promise.resolve(app.request(`/api/media?${qs}`))],
      ['admin media', (qs) => authenticatedRequest(app, 'admin', 'GET', `/admin/api/media?${qs}`)],
    ]
    for (const [name, call] of routes) {
      const over = await call(`per_page=${PAGINATION.MAX_PER_PAGE + 1}`)
      expect(over.status, `${name} at MAX+1`).toBe(400)
      const body = (await over.json()) as { error: { code: string } }
      expect(body.error.code, name).toBe('INVALID_PAGINATION')
      const at = await call(`per_page=${PAGINATION.MAX_PER_PAGE}`)
      expect(at.status, `${name} at MAX`).toBe(200)
    }
  })
})
