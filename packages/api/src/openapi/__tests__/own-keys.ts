// Zod reads an absent optional key through the prototype, so a field named
// `constructor` would see Object.prototype.constructor (a function) on every
// row. A null-prototype deep copy keeps a check to the value's own keys.
export function ownKeysOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ownKeysOnly)
  if (typeof value !== 'object' || value === null) return value
  const copy: Record<string, unknown> = Object.create(null)
  for (const [k, v] of Object.entries(value)) copy[k] = ownKeysOnly(v)
  return copy
}
