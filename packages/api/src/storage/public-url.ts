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
  // Addresses are built from the raw string, so it must already be the
  // canonical form: no surrounding whitespace (new URL trims it) and the "//"
  // new URL would otherwise supply.
  const valid =
    parsed !== null &&
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    /^https?:\/\/\S+$/i.test(value) &&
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
