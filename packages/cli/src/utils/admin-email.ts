import { sql } from '@bobbykim/manguito-cms-db'
import type { createPostgresAdapter } from '@bobbykim/manguito-cms-db'
import { normalizeEmail } from '@bobbykim/manguito-cms-core'
import type { PromptAdapter } from './prompt.js'

const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Prompts until the email is well formed and no user has it yet, and returns it
// normalized as the API stores it. Shared by createsuperuser and dev's first run.
export async function promptNewAdminEmail(
  prompt: PromptAdapter,
  db: ReturnType<typeof createPostgresAdapter>,
): Promise<string> {
  while (true) {
    const email = normalizeEmail(await prompt.input('Admin email:'))

    if (!EMAIL_FORMAT.test(email)) {
      process.stderr.write('✖ Invalid email format. Please enter a valid email address.\n')
      continue
    }

    // Case-insensitive: an older CLI stored emails as typed.
    const existing = await db.getDb().execute(
      sql`SELECT 1 FROM users WHERE lower(email) = ${email} LIMIT 1`,
    )
    if (existing.rows.length > 0) {
      process.stderr.write('✖ A user with that email already exists. Please use a different email.\n')
      continue
    }

    return email
  }
}
