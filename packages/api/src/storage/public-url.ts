// Validates an adapter's public_url option and drops one trailing slash, so
// `<public_url>/<key>` never doubles it. A bad value is a setup error, thrown
// when the adapter is created (docs/adr/0001-throw-vs-result-boundary.md).
export function normalizePublicUrl(factory: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  let parsed: URL | null
  try {
    parsed = new URL(value)
  } catch {
    parsed = null
  }
  const valid =
    parsed !== null &&
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    !value.includes('?') &&
    !value.includes('#')
  if (!valid) {
    throw new Error(
      `${factory}: public_url must be an absolute http(s) URL without a query or fragment, such as https://cdn.example.com — got '${value}'`
    )
  }
  return value.endsWith('/') ? value.slice(0, -1) : value
}

// The key after `base + '/'`, or null when the address doesn't start there or
// names nothing after it.
export function keyAfter(base: string, url: string): string | null {
  const prefix = `${base}/`
  if (!url.startsWith(prefix)) return null
  const key = url.slice(prefix.length)
  return key === '' ? null : key
}
