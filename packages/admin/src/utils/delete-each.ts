type DeleteResult = { ok: true } | { ok: false; error: { message: string } }

export type DeleteEachResult = {
  deleted: string[]
  failed: string[]
  firstError: string | null
}

// Deletes the ids one at a time and sorts them by the server's answer, so a
// caller removes only what was really deleted.
export async function deleteEach(
  ids: string[],
  del: (id: string) => Promise<DeleteResult>,
): Promise<DeleteEachResult> {
  const deleted: string[] = []
  const failed: string[] = []
  let firstError: string | null = null
  for (const id of ids) {
    const res = await del(id)
    if (res.ok) {
      deleted.push(id)
    } else {
      failed.push(id)
      firstError ??= res.error.message
    }
  }
  return { deleted, failed, firstError }
}
