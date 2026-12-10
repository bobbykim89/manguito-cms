import { expect } from 'vitest'
import { authenticatedRequest, type TestApp } from '@bobbykim/manguito-cms-test-utils'

// The reference count the admin API reports for one media item.
export async function mediaReferenceCount(app: TestApp, id: string): Promise<number> {
  const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/media/${id}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { data: { reference_count: number } }).data.reference_count
}
