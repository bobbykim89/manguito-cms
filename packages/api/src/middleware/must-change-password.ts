import type { MiddlewareHandler } from 'hono'
import { createAdminPaths } from '../paths.js'

/**
 * Refuses every admin request from a user who must change their password,
 * except the one route that lets them do it: `changePasswordPath`, the path the
 * users router registers it under (`<admin root>/users/change-password`).
 */
export function createMustChangePasswordCheck(changePasswordPath: string): MiddlewareHandler {
  return async (c, next) => {
    const user = c.get('user') as { must_change_password: boolean } | undefined

    if (
      user?.must_change_password === true &&
      c.req.path !== changePasswordPath
    ) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'PASSWORD_CHANGE_REQUIRED',
            message: 'You must change your password before continuing.',
          },
        },
        403,
      )
    }

    await next()
  }
}

/** The check for the default admin prefix (`/admin/api/users/change-password`). */
export const mustChangePasswordCheck: MiddlewareHandler = createMustChangePasswordCheck(
  createAdminPaths().changePassword(),
)
