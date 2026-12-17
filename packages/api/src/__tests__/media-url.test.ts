import { describe, it, expect } from 'vitest'
import { createMediaUrlResolver } from '../media-url'
import { createS3Adapter } from '../storage/adapters/s3'
import { createLocalAdapter } from '../storage/adapters/local'

const storage = createS3Adapter({ bucket: 'b', region: 'r', public_url: 'https://cdn.example.com' })
const urls = createMediaUrlResolver(storage)

describe('createMediaUrlResolver keyOf', () => {
  it('prefers the saved storage_key over the stored url', () => {
    // MUTATION: read the key from url first. Both name a key here, and only
    // the saved one is authoritative.
    expect(urls.keyOf({ url: 'https://b.s3.r.amazonaws.com/old/x.png', storage_key: 'k/a.png' })).toBe('k/a.png')
    // Another provider's url gives no key, so the saved key still answers.
    expect(urls.keyOf({ url: 'https://res.cloudinary.com/x/image/upload/old.png', storage_key: 'k/a.png' })).toBe('k/a.png')
  })

  it('recovers the key from a default-form url when no key is saved', () => {
    // MUTATION: no keyFromUrl fallback; legacy rows keep the bucket address.
    expect(urls.keyOf({ url: 'https://b.s3.r.amazonaws.com/k/a.png', storage_key: null })).toBe('k/a.png')
  })

  it('gives null when neither the key nor the url names one', () => {
    // MUTATION: fall back to a pathname strip, inventing a key.
    expect(urls.keyOf({ url: 'uploads/relative.png' })).toBeNull()
  })

  it('gives null for a keyless row when the adapter cannot read addresses', () => {
    // MUTATION: call keyFromUrl unguarded; an adapter without it throws.
    const { keyFromUrl: _omit, ...plainAdapter } = createLocalAdapter()
    const plain = createMediaUrlResolver(plainAdapter)
    expect(plain.keyOf({ url: 'http://localhost:3000/uploads/image/a.png', storage_key: null })).toBeNull()
  })
})

describe('createMediaUrlResolver present', () => {
  it('rebuilds url from the key and drops storage_key', () => {
    // MUTATION: return the stored url, or keep storage_key in the response.
    expect(urls.present({ id: '1', url: 'https://b.s3.r.amazonaws.com/k/a.png', storage_key: 'k/a.png' })).toEqual({
      id: '1',
      url: 'https://cdn.example.com/k/a.png',
    })
  })

  it('keeps the stored url when no key can be found, still without storage_key', () => {
    // MUTATION: drop storage_key only when a key was found.
    const out = urls.present({ id: '2', url: 'uploads/relative.png', storage_key: null })
    expect(out.url).toBe('uploads/relative.png')
    expect('storage_key' in out).toBe(false)
  })
})
