// The media kinds an upload can be, as the media table's `type` column and the
// OpenAPI documents name them.
export const VALID_MEDIA_TYPES: ReadonlySet<'image' | 'video' | 'file'> = new Set([
  'image',
  'video',
  'file',
])
