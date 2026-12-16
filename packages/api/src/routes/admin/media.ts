// Admin media routes — upload, presigned URL, update, delete
import type { Context, Hono } from 'hono'
import type { MediaRepository, StorageAdapter } from '@bobbykim/manguito-cms-core'
import { sign, verify } from 'hono/jwt'
import type { createPermissionMiddleware } from '../../middleware/permission.js'
import { createAdminPaths, type AdminPaths } from '../../paths.js'
import { parsePagination } from '../query-params.js'
import { requireUuidParam } from '../../middleware/uuid-param.js'
import { bodyNotAnObject, readJsonObject } from '../../json-body.js'
import { isForeignKeyViolation } from '../../references-in-use.js'
import { MEDIA_IN_USE_MESSAGE } from '../../repositories/media.js'

// ─── Accepted MIME types ──────────────────────────────────────────────────────

const IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
])

const VIDEO_MIME_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime'])

const FILE_MIME_TYPES = new Set(['application/pdf'])

// ─── Pending upload token ─────────────────────────────────────────────────────
// The presigned-url request and the confirm request can land on different
// serverless instances, so pending-upload state cannot live in memory. Encode it
// in a short-lived token signed with AUTH_SECRET — stateless and tamper-proof —
// and hand it to the client as media_id; confirm verifies it.

type PendingUpload = {
  key: string
  folder: 'image' | 'video' | 'file'
  mime_type: string
}

function authSecret(): string {
  const secret = process.env['AUTH_SECRET']
  if (!secret) throw new Error('AUTH_SECRET environment variable is not set')
  return secret
}

async function signPendingUpload(data: PendingUpload, expiresAt: number): Promise<string> {
  return sign({ ...data, exp: expiresAt }, authSecret())
}

async function verifyPendingUpload(token: string): Promise<PendingUpload | null> {
  try {
    const p = await verify(token, authSecret(), 'HS256') as {
      key: string
      folder: 'image' | 'video' | 'file'
      mime_type: string
    }
    return { key: p.key, folder: p.folder, mime_type: p.mime_type }
  } catch {
    return null
  }
}


async function handleDirectUpload(
  folder: 'image' | 'video' | 'file',
  acceptedTypes: Set<string>,
  mediaRepo: MediaRepository,
  storage: StorageAdapter,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  c: Context<any, any, any>,
  altRequired: boolean,
  maxFileSize: number | undefined
): Promise<Response> {
  // Direct uploads buffer the whole file in the CMS server's memory (unlike the
  // presigned flow, which uploads straight to storage). Reject oversized bodies
  // up front via Content-Length so we never buffer them — and keep max_file_size
  // under the platform payload limit on serverless (Lambda ~6 MB).
  if (maxFileSize !== undefined) {
    const contentLength = Number(c.req.header('content-length'))
    if (Number.isFinite(contentLength) && contentLength > maxFileSize) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'FILE_TOO_LARGE',
            message: `Upload exceeds the maximum size of ${maxFileSize} bytes`,
          },
        },
        413
      )
    }
  }

  let formData: FormData
  try {
    formData = await c.req.formData()
  } catch {
    return c.json(
      { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Expected multipart/form-data' } },
      422
    )
  }

  const fileField = formData.get('file')
  if (!(fileField instanceof File)) {
    return c.json(
      { ok: false, error: { code: 'VALIDATION_ERROR', message: 'file field is required' } },
      422
    )
  }

  // Defensive second check: Content-Length may be absent (chunked) or count
  // multipart overhead, so also reject on the actual decoded file size.
  if (maxFileSize !== undefined && fileField.size > maxFileSize) {
    return c.json(
      {
        ok: false,
        error: {
          code: 'FILE_TOO_LARGE',
          message: `File exceeds the maximum size of ${maxFileSize} bytes`,
        },
      },
      413
    )
  }

  const mimeType = fileField.type
  if (!acceptedTypes.has(mimeType)) {
    return c.json(
      {
        ok: false,
        error: {
          code: 'UNSUPPORTED_MIME_TYPE',
          message: `MIME type '${mimeType}' is not accepted by this endpoint`,
        },
      },
      415
    )
  }

  const altValue = formData.get('alt')
  const alt = typeof altValue === 'string' && altValue.trim() !== '' ? altValue.trim() : undefined

  if (altRequired && !alt) {
    return c.json(
      {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'alt is required for this media type',
          details: [{ field: 'alt', message: 'alt is required' }],
        },
      },
      422
    )
  }

  let presigned: Awaited<ReturnType<StorageAdapter['getPresignedUploadUrl']>>
  try {
    presigned = await storage.getPresignedUploadUrl({
      folder,
      filename: fileField.name,
      mime_type: mimeType,
    })
  } catch {
    return c.json(
      { ok: false, error: { code: 'STORAGE_ERROR', message: 'Failed to generate upload URL' } },
      502
    )
  }

  if (storage.upload) {
    try {
      const bytes = new Uint8Array(await fileField.arrayBuffer())
      await storage.upload(presigned.key, bytes, mimeType)
    } catch (err) {
      console.error('[media] storage.upload error:', err)
      return c.json(
        { ok: false, error: { code: 'STORAGE_ERROR', message: 'Storage upload failed' } },
        502
      )
    }
  }

  const url = storage.getUrl(presigned.key)
  const fileSize = fileField.size

  const item = await mediaRepo.create({
    type: folder,
    url,
    mime_type: mimeType,
    ...(alt !== undefined && { alt }),
    file_size: fileSize,
  })

  return c.json({ ok: true, data: item }, 201)
}

// ─── Register ─────────────────────────────────────────────────────────────────

export function registerAdminMediaRoutes(
  app: Hono,
  mediaRepo: MediaRepository,
  storage: StorageAdapter,
  requirePermission: ReturnType<typeof createPermissionMiddleware>,
  maxFileSize: number | undefined,
  paths: AdminPaths = createAdminPaths(),
): void {

  // POST /admin/api/media/image
  app.post(
    paths.mediaUpload('image'),
    requirePermission('media:create'),
    async (c) => {
      return handleDirectUpload('image', IMAGE_MIME_TYPES, mediaRepo, storage, c, false, maxFileSize)
    }
  )

  // POST /admin/api/media/video
  app.post(
    paths.mediaUpload('video'),
    requirePermission('media:create'),
    async (c) => {
      return handleDirectUpload('video', VIDEO_MIME_TYPES, mediaRepo, storage, c, true, maxFileSize)
    }
  )

  // POST /admin/api/media/file
  app.post(
    paths.mediaUpload('file'),
    requirePermission('media:create'),
    async (c) => {
      return handleDirectUpload('file', FILE_MIME_TYPES, mediaRepo, storage, c, true, maxFileSize)
    }
  )

  // GET /admin/api/media/presigned-url
  app.get(paths.mediaPresignedUrl(), requirePermission('media:create'), async (c) => {
    const type = c.req.query('type') as 'image' | 'video' | 'file' | undefined
    const filename = c.req.query('filename')
    const mimeType = c.req.query('mime_type')

    if (!type || !['image', 'video', 'file'].includes(type)) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'type must be one of: image, video, file',
            details: [{ field: 'type', message: 'type is required' }],
          },
        },
        422
      )
    }

    if (!filename || filename.trim() === '') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'filename is required',
            details: [{ field: 'filename', message: 'filename is required' }],
          },
        },
        422
      )
    }

    if (!mimeType || mimeType.trim() === '') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'mime_type is required',
            details: [{ field: 'mime_type', message: 'mime_type is required' }],
          },
        },
        422
      )
    }

    const accepted =
      type === 'image' ? IMAGE_MIME_TYPES : type === 'video' ? VIDEO_MIME_TYPES : FILE_MIME_TYPES

    if (!accepted.has(mimeType)) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'UNSUPPORTED_MIME_TYPE',
            message: `MIME type '${mimeType}' is not accepted for ${type} uploads`,
          },
        },
        415
      )
    }

    let presigned: Awaited<ReturnType<StorageAdapter['getPresignedUploadUrl']>>
    try {
      presigned = await storage.getPresignedUploadUrl({
        folder: type,
        filename,
        mime_type: mimeType,
      })
    } catch {
      return c.json(
        { ok: false, error: { code: 'STORAGE_ERROR', message: 'Failed to generate upload URL' } },
        502
      )
    }

    const media_id = await signPendingUpload(
      { key: presigned.key, folder: type, mime_type: mimeType },
      presigned.expires_at,
    )

    return c.json({
      ok: true,
      data: {
        upload_url: presigned.upload_url,
        // Signed, self-contained token the client posts back to /confirm/:id.
        media_id,
        expires_at: presigned.expires_at,
        // Present for storages that need a multipart POST with signed fields
        // (Cloudinary); absent for a raw PUT (S3).
        ...(presigned.method && { method: presigned.method }),
        ...(presigned.fields && { fields: presigned.fields }),
      },
    })
  })

  // POST /admin/api/media/confirm/:id
  app.post(paths.mediaConfirm(), requirePermission('media:create'), async (c) => {
    const id = c.req.param('id')!

    const pending = await verifyPendingUpload(id)
    if (!pending) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'PRESIGNED_URL_EXPIRED',
            message: 'Presigned upload not found or has expired',
          },
        },
        410
      )
    }

    // Optional: no body, or one that isn't a JSON object, gives no alt.
    const body = (await readJsonObject(c)) ?? {}
    const altValue = typeof body['alt'] === 'string' ? body['alt'].trim() : undefined

    const altRequired = pending.folder === 'video' || pending.folder === 'file'
    if (altRequired && !altValue) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'alt is required for video and file uploads',
            details: [{ field: 'alt', message: 'alt is required' }],
          },
        },
        422
      )
    }

    // Validate the actual uploaded object where the adapter supports it.
    let fileSize = 0
    if (storage.stat) {
      const meta = await storage.stat(pending.key)
      if (!meta) {
        return c.json(
          { ok: false, error: { code: 'STORAGE_ERROR', message: 'Uploaded object not found' } },
          502,
        )
      }
      const accepted =
        pending.folder === 'image' ? IMAGE_MIME_TYPES
        : pending.folder === 'video' ? VIDEO_MIME_TYPES
        : FILE_MIME_TYPES
      if (meta.content_type && !accepted.has(meta.content_type)) {
        await storage.delete(pending.key)
        return c.json(
          { ok: false, error: { code: 'UNSUPPORTED_MIME_TYPE', message: `Stored object type '${meta.content_type}' is not accepted` } },
          415,
        )
      }
      if (maxFileSize !== undefined && meta.size > maxFileSize) {
        await storage.delete(pending.key)
        return c.json(
          { ok: false, error: { code: 'FILE_TOO_LARGE', message: `Uploaded file exceeds the ${maxFileSize} byte limit` } },
          413,
        )
      }
      fileSize = meta.size
    }

    const url = storage.getUrl(pending.key)

    const item = await mediaRepo.create({
      type: pending.folder,
      url,
      mime_type: pending.mime_type,
      ...(altValue !== undefined && { alt: altValue }),
      file_size: fileSize,
    })

    return c.json({ ok: true, data: item }, 201)
  })

  // PATCH /admin/api/media/:id
  app.patch(
    paths.mediaItem(),
    requirePermission('media:edit'),
    requireUuidParam('Media item not found'),
    async (c) => {
      const id = c.req.param('id')!
      const existing = await mediaRepo.findOne(id)

      if (!existing) {
        return c.json(
          { ok: false, error: { code: 'NOT_FOUND', message: 'Media item not found' } },
          404
        )
      }

      const body = await readJsonObject(c)
      if (!body) return bodyNotAnObject(c)
      const alt = typeof body['alt'] === 'string' ? body['alt'].trim() : undefined

      const updateData: Parameters<typeof mediaRepo.update>[1] = {}
      if (alt !== undefined) updateData.alt = alt

      const updated = await mediaRepo.update(id, updateData)
      if (!updated) {
        return c.json(
          { ok: false, error: { code: 'NOT_FOUND', message: 'Media item not found' } },
          404
        )
      }

      return c.json({ ok: true, data: updated })
    }
  )

  // DELETE /admin/api/media/:id
  app.delete(
    paths.mediaItem(),
    requirePermission('media:delete'),
    requireUuidParam('Media item not found'),
    async (c) => {
      const id = c.req.param('id')!
      const item = await mediaRepo.findOne(id)

      if (!item) {
        return c.json(
          { ok: false, error: { code: 'NOT_FOUND', message: 'Media item not found' } },
          404
        )
      }

      const inUse = () =>
        c.json(
          {
            ok: false,
            error: {
              code: 'MEDIA_IN_USE',
              message: MEDIA_IN_USE_MESSAGE,
            },
          },
          409
        )

      if (item.reference_count > 0) return inUse()

      // The row goes first, and the repository refuses it if an item holds the
      // media by then (MEDIA_IN_USE), or a row it doesn't know does (a RESTRICT
      // foreign key, #140). The file must still be there for whatever shows it.
      try {
        await mediaRepo.delete(id)
      } catch (err) {
        if (isForeignKeyViolation(err) || (err as { code?: unknown }).code === 'MEDIA_IN_USE') return inUse()
        throw err
      }

      // The media is gone from the library, so the delete has succeeded. A file
      // storage failed to remove, or a url that gives no storage key, is left
      // behind and logged, not reported as a failed delete that a retry could
      // only answer with 404.
      try {
        // Derive storage key from URL.
        // Cloudinary delivery URLs: https://res.cloudinary.com/{cloud}/{type}/upload/{public_id}
        // Local delivery URLs:      http://localhost/uploads/{key}
        // For Cloudinary, the adapter key is the public_id — everything after "/upload/".
        // For local (and S3), the adapter key is the full path after the host.
        const pathname = new URL(item.url).pathname
        const uploadIdx = pathname.indexOf('/upload/')
        const key = uploadIdx >= 0
          ? pathname.slice(uploadIdx + '/upload/'.length)
          : pathname.replace(/^\//, '')
        await storage.delete(key)
      } catch (err) {
        console.error(`[media] deleted media ${id}, but couldn't remove its file (${item.url}) from storage:`, err)
      }

      return c.json({ ok: true })
    }
  )

  // GET /admin/api/media
  app.get(paths.mediaCollection(), requirePermission('media:read'), async (c) => {
    const pagination = parsePagination(c.req.query('page'), c.req.query('per_page'))

    if (!pagination.ok) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'INVALID_PAGINATION',
            message: 'page must be ≥ 1 and per_page must be between 1 and 100',
          },
        },
        400
      )
    }

    const typeParam = c.req.query('type')
    if (typeParam !== undefined && !['image', 'video', 'file'].includes(typeParam)) {
      return c.json(
        {
          ok: false,
          error: { code: 'VALIDATION_ERROR', message: 'type must be one of: image, video, file' },
        },
        422
      )
    }

    const orphanedParam = c.req.query('orphaned')
    const orphaned =
      orphanedParam === 'true' ? true : orphanedParam === 'false' ? false : undefined

    const opts: Parameters<typeof mediaRepo.findMany>[0] = {
      page: pagination.page,
      per_page: pagination.per_page,
    }
    if (typeParam !== undefined) opts.type = typeParam as 'image' | 'video' | 'file'
    if (orphaned !== undefined) opts.orphaned = orphaned

    const result = await mediaRepo.findMany(opts)

    return c.json(result)
  })

  // GET /admin/api/media/:id
  app.get(paths.mediaItem(), requirePermission('media:read'), requireUuidParam('Media item not found'), async (c) => {
    const id = c.req.param('id')!
    const item = await mediaRepo.findOne(id)

    if (!item) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Media item not found' } },
        404
      )
    }

    return c.json({ ok: true, data: item })
  })

}
