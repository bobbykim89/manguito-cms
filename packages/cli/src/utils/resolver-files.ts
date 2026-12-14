const RESOLVER_FILE = /\.(ts|mjs|js)$/
const DECLARATION_FILE = /\.d\.[mc]?ts$/

/**
 * Whether a file under programmatic.dir is a resolver module. Declaration
 * files are not: with programmatic.dir at ./src or ., the generated
 * src/manguito-env.d.ts sits beside the resolvers.
 */
export function isResolverFile(file: string): boolean {
  return RESOLVER_FILE.test(file) && !DECLARATION_FILE.test(file)
}
