import { describe, it, expect } from 'vitest'
import { graphql, GraphQLObjectType, GraphQLSchema, GraphQLString, printType } from 'graphql'
import { z } from 'zod'
import { graphqlTypeFromReturns } from '../returns-type'

const PATH = 'content--blog_post::external_post'

function build(returns: z.ZodType, names: string[] = []) {
  return graphqlTypeFromReturns(returns, 'BlogPostExternalPost', PATH, (n) => {
    names.push(n)
  })
}

// Prints the type and every type it reaches, so nested types are asserted too.
function printAll(returns: z.ZodType): string {
  const type = build(returns)
  const holder = new GraphQLObjectType({ name: 'Holder', fields: { v: { type } } })
  const schema = new GraphQLSchema({ query: new GraphQLObjectType({ name: 'Query', fields: { h: { type: holder }, s: { type: GraphQLString } } }) })
  return Object.values(schema.getTypeMap())
    .filter((t) => t.name.startsWith('BlogPost'))
    .map((t) => printType(t))
    .join('\n')
}

describe('graphqlTypeFromReturns', () => {
  it('builds a nested object type with camelCased keys', () => {
    const sdl = printAll(z.object({ blog_id: z.string(), author: z.object({ name: z.string() }) }))
    expect(sdl).toContain('type BlogPostExternalPost {')
    expect(sdl).toContain('blogId: String!')
    expect(sdl).toContain('author: BlogPostExternalPostAuthor!')
    expect(sdl).toContain('type BlogPostExternalPostAuthor {')
    expect(sdl).toContain('name: String!')
    expect(sdl).not.toContain('blog_id')
  })

  it('maps only z.int32() to Int', () => {
    const sdl = printAll(
      z.object({ a: z.int32(), b: z.int(), c: z.number().int(), d: z.number() })
    )
    expect(sdl).toContain('a: Int!')
    expect(sdl).toContain('b: Float!')
    expect(sdl).toContain('c: Float!')
    expect(sdl).toContain('d: Float!')
  })

  it('makes optional, nullable and default members nullable', () => {
    const sdl = printAll(
      z.object({
        req: z.string(),
        opt: z.string().optional(),
        nul: z.string().nullable(),
        def: z.string().default('x'),
      })
    )
    expect(sdl).toContain('req: String!')
    expect(sdl).toContain('opt: String\n')
    expect(sdl).toContain('nul: String\n')
    expect(sdl).toContain('def: String\n')
  })

  it('maps dates, booleans, enums and arrays', () => {
    const sdl = printAll(
      z.object({
        at: z.iso.datetime(),
        on: z.date(),
        ok: z.boolean(),
        kind: z.enum(['a', 'b']),
        tags: z.array(z.string()),
      })
    )
    expect(sdl).toContain('at: DateTime!')
    expect(sdl).toContain('on: DateTime!')
    expect(sdl).toContain('ok: Boolean!')
    expect(sdl).toContain('kind: BlogPostExternalPostKind!')
    expect(sdl).toContain('enum BlogPostExternalPostKind {')
    expect(sdl).toContain('tags: [String!]!')
  })

  it('falls back to String for an enum with non-identifier values', () => {
    expect(printAll(z.object({ k: z.enum(['a-b', 'c']) }))).toContain('k: String!')
  })

  it('falls back to String for an enum with a value starting with __', () => {
    expect(printAll(z.object({ k: z.enum(['__a', 'b']) }))).toContain('k: String!')
  })

  it('throws a field-named error for an object with no keys, and builds once a key is added', () => {
    expect(() => build(z.object({ meta: z.object({}) }))).toThrow(PATH)
    expect(() => build(z.object({ meta: z.object({}) }))).toThrow('Add a key to it')
    expect(() => build(z.object({}))).toThrow('has no keys')
    expect(() => build(z.object({ meta: z.object({ k: z.string() }) }))).not.toThrow()
  })

  it.each(['true', 'false', 'null'])('falls back to String for an enum with the reserved value %s', (word) => {
    expect(printAll(z.object({ k: z.enum([word, 'other']) }))).toContain('k: String!')
  })

  it('carries .describe() text as descriptions', () => {
    const sdl = printAll(z.object({ id: z.string().describe('The id') }).describe('A post'))
    expect(sdl).toContain('A post')
    expect(sdl).toContain('The id')
  })

  it('throws a fixable error for an unsupported type', () => {
    const returns = z.object({ v: z.union([z.string(), z.number()]) })
    expect(() => build(returns)).toThrow(PATH)
    expect(() => build(returns)).toThrow('remove returns')
    expect(() => build(returns)).toThrow("'union'")
    // The suggested fix clears the error.
    expect(() => build(z.object({ v: z.string() }))).not.toThrow()
  })

  it('throws when two keys camelCase to the same name', () => {
    expect(() => build(z.object({ blog_id: z.string(), blogId: z.string() }))).toThrow(/blogId/)
    expect(() => build(z.object({ blog_id: z.string(), blogRef: z.string() }))).not.toThrow()
  })

  it('throws when a key camelCases to an invalid name, and builds once renamed', () => {
    expect(() => build(z.object({ '1st': z.string() }))).toThrow(/valid GraphQL field name/)
    expect(() => build(z.object({ first: z.string() }))).not.toThrow()
  })

  it('reads each member from its original snake_case key, nested included', async () => {
    const type = build(
      z.object({ blog_id: z.string(), the_author: z.object({ full_name: z.string() }) })
    )
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          post: {
            type,
            resolve: () => ({ blog_id: 'x', the_author: { full_name: 'Ann' } }),
          },
        },
      }),
    })
    const result = await graphql({ schema, source: '{ post { blogId theAuthor { fullName } } }' })
    expect(result.errors).toBeUndefined()
    expect(result.data).toEqual({ post: { blogId: 'x', theAuthor: { fullName: 'Ann' } } })
  })

  it('registers each generated name and propagates a collision', () => {
    const names: string[] = []
    build(z.object({ author: z.object({ n: z.string() }) }), names)
    expect(names).toEqual(['BlogPostExternalPost', 'BlogPostExternalPostAuthor'])
    expect(() =>
      graphqlTypeFromReturns(z.object({ k: z.string() }), 'X', PATH, () => {
        throw new Error('collision')
      })
    ).toThrow('collision')
  })
})
