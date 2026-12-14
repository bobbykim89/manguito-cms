import { describe, it, expect } from 'vitest'
import { matchableFieldNames } from '../matchable'
import type { FieldType, ParsedContentType, ParsedTaxonomyType } from '../../index'

function field(name: string, field_type: FieldType, removed?: true) {
  return { name, field_type, ...(removed ? { removed } : {}) }
}

const fields = [
  field('title', 'text/plain'),
  field('n', 'integer'),
  field('kind', 'enum'),
  field('price', 'float'),
  field('hero', 'image'),
  field('old', 'text/plain', true),
  field('calc', 'programmatic'),
]

describe('matchableFieldNames', () => {
  it('lists id, slug and text/plain, integer and enum fields of a content type', () => {
    const schema = { schema_type: 'content-type', name: 'blog', fields } as unknown as ParsedContentType
    expect(matchableFieldNames(schema)).toEqual(['id', 'slug', 'title', 'n', 'kind'])
  })

  it('omits slug on a taxonomy type', () => {
    const schema = { schema_type: 'taxonomy-type', name: 'tag', fields } as unknown as ParsedTaxonomyType
    expect(matchableFieldNames(schema)).toEqual(['id', 'title', 'n', 'kind'])
  })
})
