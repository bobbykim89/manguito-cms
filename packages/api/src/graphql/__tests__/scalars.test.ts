import { describe, it, expect } from 'vitest'
import { parseValue as parseGqlValue } from 'graphql'
import { DateTimeScalar, JSONScalar } from '../scalars'

describe('DateTimeScalar', () => {
  it('serializes Date and ISO string to ISO-8601', () => {
    const d = new Date('2026-07-19T10:00:00.000Z')
    expect(DateTimeScalar.serialize(d)).toBe('2026-07-19T10:00:00.000Z')
    expect(DateTimeScalar.serialize('2026-07-19T10:00:00.000Z')).toBe('2026-07-19T10:00:00.000Z')
  })

  // #126: createdAt and updatedAt come back as Postgres timestamp text with no
  // zone, which is UTC. The description claimed ISO 8601, so a client parsing
  // with new Date() read them as local time.
  // MUTATION: keep 'ISO-8601 date-time string' → the schema promises a format
  // it doesn't serve and says nothing about the zone.
  it('describes the zone-less timestamp text it serves, and says it is UTC', () => {
    expect(DateTimeScalar.serialize('2026-07-19 10:00:00.123456')).toBe('2026-07-19 10:00:00.123456')
    expect(DateTimeScalar.description).toMatch(/\bUTC\b/)
    expect(DateTimeScalar.description).toMatch(/YYYY-MM-DD HH:MM:SS/)
  })
})

describe('JSONScalar', () => {
  it('serializes arbitrary JSON values unchanged', () => {
    expect(JSONScalar.serialize({ a: 1 })).toEqual({ a: 1 })
    expect(JSONScalar.serialize([1, 2])).toEqual([1, 2])
    expect(JSONScalar.serialize('x')).toBe('x')
  })

  it('parseLiteral handles nested object and list literals', () => {
    expect(JSONScalar.parseLiteral(parseGqlValue('{ a: 1, b: [1, 2] }'), undefined)).toEqual({ a: 1, b: [1, 2] })
    expect(JSONScalar.parseLiteral(parseGqlValue('[true, "x"]'), undefined)).toEqual([true, 'x'])
  })
})
