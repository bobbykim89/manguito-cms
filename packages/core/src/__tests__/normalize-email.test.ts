import { describe, it, expect } from 'vitest'
import { normalizeEmail } from '../index.js'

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
