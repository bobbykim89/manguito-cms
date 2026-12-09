import { describe, it, expect, vi } from 'vitest'
import { deleteEach } from '../delete-each'

type Result = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } }

const ok: Result = { ok: true, data: null }
const offline: Result = {
  ok: false,
  error: { code: 'NETWORK_ERROR', message: "Couldn't reach the server. Check your connection and try again." },
}

describe('deleteEach', () => {
  // The media library removed every selected item and reported them all
  // deleted, whatever the server answered.
  // MUTATION: count every id as deleted → a failed delete is hidden from the grid.
  it('reports which ids were deleted and which failed, with the first failure message', async () => {
    const del = vi.fn(async (id: string) => (id === 'b' ? offline : ok))

    const result = await deleteEach(['a', 'b', 'c'], del)

    expect(result).toEqual({
      deleted: ['a', 'c'],
      failed: ['b'],
      firstError: "Couldn't reach the server. Check your connection and try again.",
    })
    expect(del.mock.calls.map(c => c[0])).toEqual(['a', 'b', 'c'])
  })

  // MUTATION: report a failure when every delete succeeds → a spurious error toast.
  it('reports no failure when every delete succeeds', async () => {
    const result = await deleteEach(['a', 'b'], async () => ok)

    expect(result).toEqual({ deleted: ['a', 'b'], failed: [], firstError: null })
  })
})
