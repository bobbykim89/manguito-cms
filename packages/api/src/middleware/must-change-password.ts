import type { MiddlewareHandler } from 'hono'
import { createAdminPaths } from '../paths.js'

// The one route a user who must change their password may still call: the
// path the users router registers it under.
const changePasswordPath = createAdminPaths().changePassword()

export const mustChangePasswordCheck: MiddlewareHandler = async (c, next) => {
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
