import { linkUniqueName } from '@bobbykim/manguito-cms-db'

// Name of the unique constraint on a link table, for registry diagnostics.
export function linkConstraintFor(table: string): string {
  return linkUniqueName(table)
}
