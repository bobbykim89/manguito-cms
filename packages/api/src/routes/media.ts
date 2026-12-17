import type { Hono, Handler, MiddlewareHandler } from 'hono'
import type { PublicPaths } from '../paths.js'
import { parsePagination } from './query-params.js'
import { requireUuidParam } from '../middleware/uuid-param.js'
import type { ApiMediaRepository } from '../repositories/media.js'

export const VALID_MEDIA_TYPES: ReadonlySet<'image' | 'video' | 'file'> = new Set([
  'image',
  'video',
  'file',
])

export function registerPublicMediaRoutes(
  app: Hono,
  mediaRepo: ApiMediaRepository,
  paths: PublicPaths,
  listRateLimit?: MiddlewareHandler
): void {
  const mediaListHandler: Handler = async (c) => {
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
    if (typeParam !== undefined && !(VALID_MEDIA_TYPES as ReadonlySet<string>).has(typeParam)) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `type must be one of: image, video, file`,
          },
        },
        422
      )
    }

    const opts: Parameters<typeof mediaRepo.findMany>[0] = {
      page: pagination.page,
      per_page: pagination.per_page,
    }
    if (typeParam !== undefined) {
      opts.type = typeParam as 'image' | 'video' | 'file'
    }

    const result = await mediaRepo.findMany(opts)
    return c.json(result)
  }

  if (listRateLimit) {
    app.get(paths.mediaCollection(), listRateLimit, mediaListHandler)
  } else {
    app.get(paths.mediaCollection(), mediaListHandler)
  }

  app.get(paths.mediaItem(), requireUuidParam('Media item not found'), async (c) => {
    // paths.mediaItem() always appends a literal ':id' segment, but its return
    // type is the widened `string` from PublicPaths, so Hono can't statically
    // prove the param is present.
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
