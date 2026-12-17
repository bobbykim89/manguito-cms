import { describe, it, expect } from 'vitest'
import { createS3Adapter } from '../s3'
import { createCloudinaryAdapter } from '../cloudinary'
import { createLocalAdapter } from '../local'

describe('S3 adapter public_url', () => {
  const base = { bucket: 'b', region: 'us-west-2' }

  it('keeps the default bucket address without public_url', () => {
    // MUTATION: change the default form; existing projects' addresses move.
    expect(createS3Adapter(base).getUrl('p/image/u.png')).toBe(
      'https://b.s3.us-west-2.amazonaws.com/p/image/u.png'
    )
  })

  it('builds addresses from public_url, dropping one trailing slash', () => {
    // MUTATION: getUrl ignores public_url, or keeps the trailing slash ("assets//p").
    const s3 = createS3Adapter({ ...base, public_url: 'https://cdn.example.com/assets/' })
    expect(s3.getUrl('p/image/u.png')).toBe('https://cdn.example.com/assets/p/image/u.png')
  })

  it('recovers the key from the default and the public_url form', () => {
    // MUTATION: keyFromUrl only reverses one of the two forms.
    const s3 = createS3Adapter({ ...base, public_url: 'https://cdn.example.com/assets' })
    expect(s3.keyFromUrl?.('https://b.s3.us-west-2.amazonaws.com/p/image/u.png')).toBe('p/image/u.png')
    expect(s3.keyFromUrl?.('https://cdn.example.com/assets/p/image/u.png')).toBe('p/image/u.png')
  })

  it('gives no key for another bucket, region or address', () => {
    // MUTATION: a host-agnostic pathname strip answers every address.
    const s3 = createS3Adapter({ ...base, public_url: 'https://cdn.example.com/assets' })
    expect(s3.keyFromUrl?.('https://other.s3.us-west-2.amazonaws.com/p/image/u.png')).toBeNull()
    expect(s3.keyFromUrl?.('https://b.s3.eu-west-1.amazonaws.com/x.png')).toBeNull()
    expect(s3.keyFromUrl?.('uploads/relative.png')).toBeNull()
    expect(s3.keyFromUrl?.('https://cdn.example.com/elsewhere.png')).toBeNull()
  })
})

describe('Cloudinary adapter public_url', () => {
  it('keeps the default address without public_url', () => {
    // MUTATION: change the default form.
    expect(createCloudinaryAdapter({ cloud_name: 'demo' }).getUrl('f/video/u.mp4')).toBe(
      'https://res.cloudinary.com/demo/video/upload/f/video/u.mp4'
    )
  })

  it('builds the custom-domain form from public_url', () => {
    // MUTATION: getUrl ignores public_url, or keeps the cloud name in the path.
    const c = createCloudinaryAdapter({ cloud_name: 'demo', public_url: 'https://media.example.com' })
    expect(c.getUrl('f/video/u.mp4')).toBe('https://media.example.com/video/upload/f/video/u.mp4')
  })

  it('recovers the key from both forms', () => {
    // MUTATION: keyFromUrl only reverses one of the two forms.
    const c = createCloudinaryAdapter({ cloud_name: 'demo', public_url: 'https://media.example.com' })
    expect(c.keyFromUrl?.('https://res.cloudinary.com/demo/video/upload/f/video/u.mp4')).toBe('f/video/u.mp4')
    expect(c.keyFromUrl?.('https://media.example.com/image/upload/f/image/u.png')).toBe('f/image/u.png')
  })

  it("gives no key for another cloud's address", () => {
    // MUTATION: skip the cloud-name check.
    const c = createCloudinaryAdapter({ cloud_name: 'demo' })
    expect(c.keyFromUrl?.('https://res.cloudinary.com/other/image/upload/x.png')).toBeNull()
  })
})

describe('local adapter public_url', () => {
  it('keeps the default address without public_url', () => {
    // MUTATION: change the default form.
    expect(createLocalAdapter().getUrl('image/u.png')).toBe('http://localhost:3000/uploads/image/u.png')
  })

  it('appends /uploads to public_url', () => {
    // MUTATION: /uploads not appended; the server serves files only there.
    const local = createLocalAdapter({ public_url: 'https://cms.example.com' })
    expect(local.getUrl('image/u.png')).toBe('https://cms.example.com/uploads/image/u.png')
  })

  it('recovers the key from both forms', () => {
    // MUTATION: keyFromUrl only reverses one of the two forms.
    const local = createLocalAdapter({ public_url: 'https://cms.example.com' })
    expect(local.keyFromUrl?.('http://localhost:3000/uploads/image/u.png')).toBe('image/u.png')
    expect(local.keyFromUrl?.('https://cms.example.com/uploads/image/u.png')).toBe('image/u.png')
  })

  it('gives no key for an address the adapter never produced', () => {
    // MUTATION: match on the "/uploads/" path alone, whatever the host.
    expect(createLocalAdapter().keyFromUrl?.('http://localhost/uploads/image/u.png')).toBeNull()
  })
})

describe('public_url validation', () => {
  const factories = [
    ['createS3Adapter', (public_url: string) => createS3Adapter({ bucket: 'b', region: 'r', public_url })],
    ['createCloudinaryAdapter', (public_url: string) => createCloudinaryAdapter({ cloud_name: 'demo', public_url })],
    ['createLocalAdapter', (public_url: string) => createLocalAdapter({ public_url })],
  ] as const

  for (const [name, make] of factories) {
    it(`${name} refuses an address that is not absolute http(s)`, () => {
      // MUTATION: accept any string, or word the message differently from the spec.
      expect(() => make('cdn.example.com')).toThrow(
        `${name}: public_url must be an absolute http(s) URL without a query or fragment, such as https://cdn.example.com — got 'cdn.example.com'`
      )
      expect(() => make('ftp://cdn.example.com')).toThrow(`${name}: public_url must be`)
    })

    it(`${name} refuses a query or fragment`, () => {
      // MUTATION: validate the protocol only.
      expect(() => make('https://cdn.example.com?x=1')).toThrow(`${name}: public_url must be`)
      expect(() => make('https://cdn.example.com#f')).toThrow(`${name}: public_url must be`)
    })

    it(`${name} refuses surrounding whitespace and a missing //`, () => {
      // MUTATION: validate only what new URL parses. Both of these parse, and
      // every address built from them is broken: a trailing newline from an
      // env file lands inside each url, and "https:cdn.example.com/k" is a
      // relative path to a browser.
      expect(() => make('https://cdn.example.com\n')).toThrow(`${name}: public_url must be`)
      expect(() => make(' https://cdn.example.com')).toThrow(`${name}: public_url must be`)
      expect(() => make('https:cdn.example.com')).toThrow(`${name}: public_url must be`)
    })

    it(`${name} accepts the form the message suggests`, () => {
      // MUTATION: the message suggests a form the validator rejects.
      expect(() => make('https://cdn.example.com')).not.toThrow()
    })
  }
})
