import { describe, it, expect } from 'vitest'
import { isValidEmail, normalizeEmail } from '../index.js'

// #112: the API and the CLI store and look up users by email. They must
// normalize an email the same way, or a user one created can't be found by
// the other: a superuser created as "Admin@Example.com" couldn't log in.
describe('normalizeEmail', () => {
  // MUTATION: drop the toLowerCase → the stored form keeps the typed case.
  it('lowercases the email', () => {
    expect(normalizeEmail('Admin@Example.COM')).toBe('admin@example.com')
  })

  // MUTATION: drop the trim → a pasted trailing space becomes part of the email.
  it('trims surrounding whitespace', () => {
    expect(normalizeEmail('  admin@example.com \t')).toBe('admin@example.com')
  })
})

// #117: the API and the CLI must refuse the same malformed emails.
describe('isValidEmail', () => {
  // MUTATION: return true for everything → each of these is accepted.
  it.each([
    ['no @', 'not-an-email'],
    ['no domain dot', 'admin@example'],
    ['nothing before @', '@example.com'],
    ['two @', 'a@b@example.com'],
    ['inner space', 'ad min@example.com'],
    ['empty', ''],
  ])('refuses an email with %s', (_label, email) => {
    expect(isValidEmail(email)).toBe(false)
  })

  // MUTATION: return false for everything → a real email is refused.
  it.each(['admin@example.com', 'first.last+tag@sub.example.co'])('accepts %s', (email) => {
    expect(isValidEmail(email)).toBe(true)
  })
})
