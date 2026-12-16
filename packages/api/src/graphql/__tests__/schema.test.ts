import { describe, it, expect } from 'vitest'
import { graphql, printSchema } from 'graphql'
import { buildGraphQLSchema } from '../schema'
import type { GraphQLContext } from '../context'
import type { SchemaRegistry } from '@bobbykim/manguito-cms-core'
import { z } from 'zod'

// Minimal registry: one content type "post" with a text field and a date system field.
const registry = {
  content_types: {
    'content--post': {
      schema_type: 'content-type',
      name: 'content--post',
      label: 'Post',
      only_one: false,
      fields: [
        {
          name: 'blog_title',
          label: 'Title',
          field_type: 'text/plain',
          required: true,
          db_column: { column_name: 'blog_title', column_type: 'varchar', nullable: false },
          ui_component: { component: 'text-input' },
        },
      ],
      system_fields: [],
    },
  },
  taxonomy_types: {},
  paragraph_types: {},
  enum_types: {},
} as unknown as SchemaRegistry

function fakeCtx(rows: Record<string, unknown>[]): GraphQLContext {
  const repo = {
    findMany: async () => ({ ok: true, data: rows, meta: { total: rows.length, page: 1, per_page: 10, total_pages: 1, has_next: false, has_prev: false } }),
    findBySlug: async (slug: string) => rows.find((r) => r['slug'] === slug) ?? null,
  }
  return {
    repos: { 'content--post': repo as never },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any
}

describe('buildGraphQLSchema', () => {
  it('exposes camelCase types and queries', () => {
    const sdl = printSchema(buildGraphQLSchema(registry))
    expect(sdl).toContain('type Post')
    expect(sdl).toContain('posts(')
    expect(sdl).toContain('post(slug: String!): Post')
    expect(sdl).toContain('blogTitle')
    expect(sdl).toContain('createdAt: DateTime')
  })

  it('builds multiple types across content and taxonomy namespaces', () => {
    const multiRegistry = {
      content_types: {
        'content--post': {
          schema_type: 'content-type',
          name: 'content--post',
          label: 'Post',
          only_one: false,
          fields: [],
          system_fields: [],
        },
      },
      taxonomy_types: {
        'taxonomy--category': {
          schema_type: 'taxonomy-type',
          name: 'taxonomy--category',
          label: 'Category',
          fields: [],
          system_fields: [],
        },
      },
      paragraph_types: {},
      enum_types: {},
    } as unknown as SchemaRegistry

    const sdl = printSchema(buildGraphQLSchema(multiRegistry))
    expect(sdl).toContain('type Post')
    expect(sdl).toContain('type Category')
    expect(sdl).toContain('posts(')
    expect(sdl).toContain('categories(')
  })

  it('throws a clear error when two schemas produce the same GraphQL type name', () => {
    const collidingRegistry = {
      content_types: {
        'content--author': {
          schema_type: 'content-type',
          name: 'content--author',
          label: 'Author',
          only_one: false,
          fields: [],
          system_fields: [],
        },
      },
      taxonomy_types: {
        'taxonomy--author': {
          schema_type: 'taxonomy-type',
          name: 'taxonomy--author',
          label: 'Author',
          fields: [],
          system_fields: [],
        },
      },
      paragraph_types: {},
      enum_types: {},
    } as unknown as SchemaRegistry

    expect(() => buildGraphQLSchema(collidingRegistry)).toThrow(/Author/)
    expect(() => buildGraphQLSchema(collidingRegistry)).toThrow(/content--author/)
    expect(() => buildGraphQLSchema(collidingRegistry)).toThrow(/taxonomy--author/)
  })

  it('throws a clear error when a taxonomy and a paragraph type produce the same GraphQL type name', () => {
    const colliding = {
      content_types: {},
      taxonomy_types: {
        'taxonomy--tag': { schema_type: 'taxonomy-type', name: 'taxonomy--tag', label: 'Tag', fields: [], system_fields: [] },
      },
      paragraph_types: {
        'paragraph--tag': { schema_type: 'paragraph-type', name: 'paragraph--tag', label: 'Tag', fields: [], system_fields: [] },
      },
      enum_types: {},
    } as unknown as SchemaRegistry
    expect(() => buildGraphQLSchema(colliding)).toThrow(
      /GraphQL type name collision: 'Tag' is produced by both 'taxonomy--tag' and 'paragraph--tag'/
    )
  })

  it('resolves a list query mapping snake_case rows to camelCase fields', async () => {
    const schema = buildGraphQLSchema(registry)
    const rows = [{ id: '1', slug: 'hi', published: true, blog_title: 'Hello', created_at: new Date('2026-07-19T00:00:00Z') }]
    const result = await graphql({
      schema,
      source: `{ posts { data { blogTitle createdAt } meta { total perPage } } }`,
      contextValue: fakeCtx(rows),
    })
    expect(result.errors).toBeUndefined()
    expect(result.data).toEqual({
      posts: { data: [{ blogTitle: 'Hello', createdAt: '2026-07-19T00:00:00.000Z' }], meta: { total: 1, perPage: 10 } },
    })
  })
})

describe('buildGraphQLSchema — programmatic returns', () => {
  const programmaticRegistry = {
    ...registry,
    content_types: {
      'content--blog_post': {
        schema_type: 'content-type',
        name: 'content--blog_post',
        label: 'Blog post',
        only_one: false,
        fields: [
          {
            name: 'external_post',
            label: 'External',
            field_type: 'programmatic',
            required: true,
            db_column: null,
            ui_component: { component: 'none' },
          },
        ],
        system_fields: [],
      },
    },
  } as unknown as SchemaRegistry

  it('types the field <Type><Field>, nullable, when the definition has returns', () => {
    const sdl = printSchema(
      buildGraphQLSchema(programmaticRegistry, {}, undefined, {}, () => ({
        returns: z.object({ title: z.string() }),
      }))
    )
    expect(sdl).toContain('externalPost: BlogPostExternalPost\n')
    expect(sdl).toContain('type BlogPostExternalPost {')
    expect(sdl).toContain('title: String!')
  })

  it('keeps JSON when the definition has no returns', () => {
    const sdl = printSchema(
      buildGraphQLSchema(programmaticRegistry, {}, undefined, {}, () => ({}))
    )
    expect(sdl).toContain('externalPost: JSON!')
    expect(sdl).not.toContain('BlogPostExternalPost')
  })

  it('throws a collision when a generated name matches an existing type', () => {
    const colliding = {
      ...programmaticRegistry,
      content_types: {
        ...programmaticRegistry.content_types,
        'content--blog_post_external_post': {
          schema_type: 'content-type',
          name: 'content--blog_post_external_post',
          label: 'Clash',
          only_one: false,
          fields: [],
          system_fields: [],
        },
      },
    } as unknown as SchemaRegistry
    expect(() =>
      buildGraphQLSchema(colliding, {}, undefined, {}, () => ({ returns: z.object({ a: z.string() }) }))
    ).toThrow(/GraphQL type name collision: 'BlogPostExternalPost'/)
  })

  // A registry with one content type and one programmatic field on it.
  function withField(type: string, field: string, extra: Record<string, unknown> = {}): SchemaRegistry {
    return {
      ...registry,
      content_types: {
        [`content--${type}`]: {
          schema_type: 'content-type',
          name: `content--${type}`,
          label: type,
          only_one: false,
          fields: [
            {
              name: field,
              label: field,
              field_type: 'programmatic',
              required: false,
              db_column: null,
              ui_component: { component: 'none' },
            },
          ],
          system_fields: [],
          ...extra,
        },
      },
    } as unknown as SchemaRegistry
  }
  const typed = () => ({ returns: z.object({ a: z.string() }) })

  it('throws a collision when a generated name matches a built-in type, and renaming the field clears it', () => {
    expect(() => buildGraphQLSchema(withField('page', 'meta'), {}, undefined, {}, typed)).toThrow(
      /GraphQL type name collision: 'PageMeta'[\s\S]*content--page::meta[\s\S]*Rename the programmatic field/
    )
    expect(() => buildGraphQLSchema(withField('page', 'seo'), {}, undefined, {}, typed)).not.toThrow()
  })

  it.each([
    ['page', 'list', 'PageList'],
    ['page', 'filter', 'PageFilter'],
    ['page', 'sort_field', 'PageSortField'],
    ['date', 'time', 'DateTime'],
    ['date', 'time_filter', 'DateTimeFilter'],
    ['sort', 'order', 'SortOrder'],
  ])('throws a collision for content--%s field %s, which generates %s', (type, field, name) => {
    expect(() => buildGraphQLSchema(withField(type, field), {}, undefined, {}, typed)).toThrow(
      `GraphQL type name collision: '${name}'`
    )
  })

  // A registry with one taxonomy type and one programmatic field on it.
  function withTaxonomyField(type: string, field: string): SchemaRegistry {
    return {
      ...registry,
      content_types: {},
      taxonomy_types: {
        [`taxonomy--${type}`]: {
          schema_type: 'taxonomy-type',
          name: `taxonomy--${type}`,
          label: type,
          fields: [
            {
              name: field,
              label: field,
              field_type: 'programmatic',
              required: false,
              db_column: null,
              ui_component: { component: 'none' },
            },
          ],
          system_fields: [],
        },
      },
    } as unknown as SchemaRegistry
  }

  it.each([
    ['tag', 'list', 'TagList'],
    ['tag', 'filter', 'TagFilter'],
    ['tag', 'sort_field', 'TagSortField'],
  ])('throws a collision for taxonomy--%s field %s, which generates %s', (type, field, name) => {
    // MUTATION: taxonomy types claim only <Type>List, so the field's type and
    // the list's filter or sort enum share a name and graphql-js throws its
    // own "uniquely named types" error instead.
    expect(() => buildGraphQLSchema(withTaxonomyField(type, field), {}, undefined, {}, typed)).toThrow(
      `GraphQL type name collision: '${name}'`
    )
  })

  it("names a schema whose type name matches a taxonomy list's filter, and renaming it clears the error", () => {
    // MUTATION: drop the taxonomy Filter claim, so graphql-js's generic
    // "uniquely named types" error replaces the named one; or give advice
    // that does not clear it.
    const pair = (contentName: string) =>
      ({
        ...registry,
        content_types: {
          [contentName]: { schema_type: 'content-type', name: contentName, label: 'x', only_one: true, fields: [], system_fields: [] },
        },
        taxonomy_types: {
          'taxonomy--tag': { schema_type: 'taxonomy-type', name: 'taxonomy--tag', label: 'Tag', fields: [], system_fields: [] },
        },
      }) as unknown as SchemaRegistry
    expect(() => buildGraphQLSchema(pair('content--tag_filter'), {}, undefined, {})).toThrow(
      /GraphQL type name collision: 'TagFilter'[\s\S]*Rename one schema's machine name segment/
    )
    expect(() => buildGraphQLSchema(pair('content--tag_filters'), {}, undefined, {})).not.toThrow()
  })

  it('accepts the taxonomy field once renamed, as the collision message says', () => {
    expect(() => buildGraphQLSchema(withTaxonomyField('tag', 'seo'), {}, undefined, {}, typed)).not.toThrow()
  })

  it('throws a collision with a registry enum a field references, and renaming the field clears it', () => {
    const withEnum = (field: string): SchemaRegistry => {
      const base = withField('page', field) as unknown as {
        content_types: Record<string, { fields: unknown[] }>
      }
      base.content_types['content--page']!.fields.push({
        name: 'state',
        label: 'State',
        field_type: 'enum',
        required: false,
        db_column: { column_name: 'state', column_type: 'varchar', nullable: true },
        ui_component: { component: 'select', enum_ref: 'page_status' },
      })
      return { ...base, enum_types: { page_status: { name: 'page_status', values: ['draft', 'live'] } } } as unknown as SchemaRegistry
    }
    expect(() => buildGraphQLSchema(withEnum('status'), {}, undefined, {}, typed)).toThrow(
      /GraphQL type name collision: 'PageStatus'/
    )
    expect(() => buildGraphQLSchema(withEnum('stage'), {}, undefined, {}, typed)).not.toThrow()
  })

  it('throws a collision when two generated names from one returns match, and renaming a key clears it', () => {
    const returns = (first: string) =>
      z.object({
        [first]: z.object({ x: z.string() }),
        author: z.object({ name: z.object({ y: z.string() }) }),
      })
    expect(() =>
      buildGraphQLSchema(programmaticRegistry, {}, undefined, {}, () => ({ returns: returns('authorName') }))
    ).toThrow(/GraphQL type name collision: 'BlogPostExternalPostAuthorName'[\s\S]*Rename a key in its returns/)
    expect(() =>
      buildGraphQLSchema(programmaticRegistry, {}, undefined, {}, () => ({ returns: returns('writerName') }))
    ).not.toThrow()
  })
})
