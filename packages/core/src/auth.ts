import bcrypt from 'bcryptjs'

const SALT_ROUNDS = 12

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, SALT_ROUNDS)
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  return bcrypt.compare(password, stored)
}

// The one form an email is stored and looked up in, shared by every package
// that writes or reads users, so a user created by one is found by the others.
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// The one email format check the API and the CLI share: something@domain.tld
// with no spaces and a single @. Pass the normalized email.
export function isValidEmail(email: string): boolean {
  return EMAIL_FORMAT.test(email)
}
