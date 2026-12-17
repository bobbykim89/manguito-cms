import type {
  DbColumnType,
  ParsedField,
  ParsedParagraphType,
  SchemaRegistry,
  SystemField,
} from '@bobbykim/manguito-cms-core'
import { checkConstraintName, explicitForeignKeyName } from '../constraint-names'
import { linkUniqueName } from '../link-tables'

// ─── File Header ──────────────────────────────────────────────────────────────

function generateFileHeader(): string {
  return (
    "import * as s from 'drizzle-orm/pg-core'\n" +
    "import { sql } from 'drizzle-orm'"
  )
}

// ─── System Tables ────────────────────────────────────────────────────────────

// The media table has no reference_count column: the api derives reference
// counts when media is read (ADR api/0014), and projects upgrading from a
// version that had the column drop it on their next migration (#142).
// storage_key holds the adapter key the api builds each media address from on
// every read (ADR api/0016). It is nullable: rows uploaded before it existed
// have none, and the api recovers their key from url instead.
const SYSTEM_TABLES_SECTION = `// ─── System Tables ──────────────────────────────────────────────────────────
export const media = s.pgTable('media', {
  id: s.uuid('id').primaryKey().defaultRandom(),
  type: s.varchar('type', { length: 50 }).notNull(),
  url: s.varchar('url', { length: 2048 }).notNull(),
  storage_key: s.varchar('storage_key', { length: 1024 }),
  mime_type: s.varchar('mime_type', { length: 255 }).notNull(),
  alt: s.varchar('alt', { length: 255 }),
  file_size: s.integer('file_size').notNull(),
  width: s.integer('width'),
  height: s.integer('height'),
  duration: s.integer('duration'),
  created_at: s.timestamp('created_at').default(sql\`timezone('utc'::text, now())\`).notNull(),
  updated_at: s.timestamp('updated_at').default(sql\`timezone('utc'::text, now())\`).notNull(),
})

export const base_paths = s.pgTable('base_paths', {
  id: s.uuid('id').primaryKey().defaultRandom(),
  name: s.varchar('name', { length: 255 }).notNull().unique(),
  path: s.varchar('path', { length: 1024 }).notNull().unique(),
  created_at: s.timestamp('created_at').default(sql\`timezone('utc'::text, now())\`).notNull(),
  updated_at: s.timestamp('updated_at').default(sql\`timezone('utc'::text, now())\`).notNull(),
})

export const roles = s.pgTable('roles', {
  id: s.uuid('id').primaryKey().defaultRandom(),
  name: s.varchar('name', { length: 255 }).notNull().unique(),
  label: s.varchar('label', { length: 255 }).notNull(),
  is_system: s.boolean('is_system').notNull().default(false),
  hierarchy_level: s.integer('hierarchy_level').notNull().unique(),
  permissions: s.text('permissions').array().notNull(),
  created_at: s.timestamp('created_at').default(sql\`timezone('utc'::text, now())\`).notNull(),
  updated_at: s.timestamp('updated_at').default(sql\`timezone('utc'::text, now())\`).notNull(),
})

export const users = s.pgTable('users', {
  id: s.uuid('id').primaryKey().defaultRandom(),
  email: s.varchar('email', { length: 255 }).notNull().unique(),
  password_hash: s.varchar('password_hash', { length: 255 }).notNull(),
  role_id: s.uuid('role_id')
    .notNull()
    .references(() => roles.id, { onDelete: 'restrict' }),
  token_version: s.integer('token_version').notNull().default(0),
  must_change_password: s.boolean('must_change_password').notNull().default(false),
  created_at: s.timestamp('created_at').default(sql\`timezone('utc'::text, now())\`).notNull(),
  updated_at: s.timestamp('updated_at').default(sql\`timezone('utc'::text, now())\`).notNull(),
})`

// The DEFAULT for a timestamp a row is stamped with when it is written. The
// columns have no time zone, so they keep whatever wall-clock text they get;
// now() converts to the database session's zone, and timezone('utc'::text, now()) is
// UTC whatever that zone is (#128). The api's writes use the same expression
// (packages/api/src/db-now.ts), and the admin reads the text as UTC.
//
// Written as Postgres stores it ('utc'::text): drizzle-kit push compares this
// text with the database's, so any other spelling plans a default change on
// every push.
const UTC_NOW_DEFAULT = "default(sql`timezone('utc'::text, now())`)"

// ─── Column Generators ────────────────────────────────────────────────────────

export function generateSystemFieldColumn(field: SystemField): string {
  const { name, db_type, primary_key, default: defaultVal, nullable } = field
  const col = buildSystemBase(name, db_type, primary_key, defaultVal)
  return primary_key || nullable ? col : col + '.notNull()'
}

function buildSystemBase(
  name: string,
  db_type: SystemField['db_type'],
  primary_key: boolean | undefined,
  defaultVal: string | undefined,
): string {
  switch (db_type) {
    case 'uuid':
      return primary_key
        ? `s.uuid('${name}').primaryKey().defaultRandom()`
        : `s.uuid('${name}')`
    case 'varchar':
      return `s.varchar('${name}')`
    case 'boolean': {
      const suffix =
        defaultVal === 'false'
          ? '.default(false)'
          : defaultVal === 'true'
            ? '.default(true)'
            : ''
      return `s.boolean('${name}')${suffix}`
    }
    case 'timestamp':
      return defaultVal === 'now()'
        ? `s.timestamp('${name}').${UTC_NOW_DEFAULT}`
        : `s.timestamp('${name}')`
    case 'integer':
      return defaultVal !== undefined
        ? `s.integer('${name}').default(${Number(defaultVal)})`
        : `s.integer('${name}')`
  }
}

function mapOnDelete(
  on_delete: 'CASCADE' | 'SET NULL' | 'RESTRICT',
): string {
  if (on_delete === 'CASCADE') return 'cascade'
  if (on_delete === 'SET NULL') return 'set null'
  return 'restrict'
}

// `inlineReference: false` leaves out `.references(...)`; the caller names the
// foreign key in the table's constraint callback instead.
export function generateFieldColumn(
  field: ParsedField,
  options: { inlineReference?: boolean } = {},
): string | null {
  const { inlineReference = true } = options
  if (field.field_type === 'paragraph' || field.db_column === null) return null

  const col = field.db_column
  if (col.junction) return null

  const n = col.column_name
  const isEnum =
    col.check_constraint !== undefined && col.check_constraint.length > 0

  let expr = buildFieldBase(n, col.column_type, isEnum, field.validation.limit)

  if (!col.nullable) expr += '.notNull()'

  if (col.foreign_key && inlineReference) {
    const onDelete = mapOnDelete(col.foreign_key.on_delete)
    expr += `.references(() => ${tableNameToVarName(col.foreign_key.table)}.${col.foreign_key.column}, { onDelete: '${onDelete}' })`
  }

  return expr
}

function buildFieldBase(
  name: string,
  column_type: DbColumnType,
  isEnum: boolean,
  limit: number | undefined,
): string {
  switch (column_type) {
    case 'varchar':
      return isEnum
        ? `s.varchar('${name}')`
        : `s.varchar('${name}', { length: ${limit ?? 255} })`
    case 'text':
      return `s.text('${name}')`
    case 'integer':
      return `s.integer('${name}')`
    case 'decimal':
      return `s.decimal('${name}', { precision: 10, scale: 4 })`
    case 'boolean':
      return `s.boolean('${name}')`
    case 'timestamp':
      return `s.timestamp('${name}')`
    case 'uuid':
      return `s.uuid('${name}')`
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function tableNameToVarName(tableName: string): string {
  return tableName.replace(/-/g, '_')
}

// A CHECK's IN list as SQL text, e.g. `'draft', 'don''t know'`. Core accepts
// any non-empty string as an enum value, so `'` is doubled for SQL (#96).
function enumInList(values: string[]): string {
  return values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ')
}

// One entry of a table's constraint callback: an explicitly named foreign key.
function foreignKeyEntry(column: string, name: string, target: string, onDelete: string): string {
  return `    ${column}_fk: s.foreignKey({ name: '${name}', columns: [table.${column}], foreignColumns: [${target}] }).onDelete('${onDelete}'),`
}

function generateTableDef(
  tableName: string,
  varName: string,
  systemFields: SystemField[],
  fields: ParsedField[],
): string {
  const colLines: string[] = []

  for (const f of systemFields) {
    colLines.push(`${f.name}: ${generateSystemFieldColumn(f)},`)
  }

  // A foreign key whose drizzle name passes 63 characters is named in the
  // constraint callback; the rest keep their inline `.references(...)`.
  const namedForeignKeys: string[] = []

  for (const f of fields) {
    const col = f.db_column
    const fk = col?.foreign_key
    const explicitName = col && fk ? explicitForeignKeyName(tableName, col.column_name, fk.table, fk.column) : null
    const colExpr = generateFieldColumn(f, { inlineReference: explicitName === null })
    if (colExpr === null) continue
    colLines.push(`${col!.column_name}: ${colExpr},`)
    if (col && fk && explicitName !== null) {
      namedForeignKeys.push(
        // A reference to the table itself goes through the callback's `table`:
        // the exported const would be read inside its own initializer.
        foreignKeyEntry(
          col.column_name,
          explicitName,
          `${fk.table === tableName ? 'table' : tableNameToVarName(fk.table)}.${fk.column}`,
          mapOnDelete(fk.on_delete),
        ),
      )
    }
  }

  const enumFields = fields.filter(
    (f) => (f.db_column?.check_constraint?.length ?? 0) > 0,
  )

  if (enumFields.length === 0 && namedForeignKeys.length === 0) {
    const colBlock = colLines.map((l) => `  ${l}`).join('\n')
    return `export const ${varName} = s.pgTable('${tableName}', {\n${colBlock}\n})`
  }

  const colBlock = colLines.map((l) => `    ${l}`).join('\n')
  const checks = enumFields.map((f) => {
    const col = f.db_column!
    const cname = checkConstraintName(col.column_name)
    // The IN list goes in through sql.raw as a JSON string. Written straight
    // into the sql`` template, a value's `\`, backtick, `${` or CRLF would
    // change when the template literal is cooked.
    return [
      `    ${cname}: s.check(`,
      `      '${cname}',`,
      `      sql\`\${table.${col.column_name}} IN (\${sql.raw(${JSON.stringify(enumInList(col.check_constraint!))})})\``,
      `    ),`,
    ].join('\n')
  })
  const constraints = [...checks, ...namedForeignKeys].join('\n')

  return [
    `export const ${varName} = s.pgTable(`,
    `  '${tableName}',`,
    `  {`,
    colBlock,
    `  },`,
    `  (table) => ({`,
    constraints,
    `  })`,
    `)`,
  ].join('\n')
}

// ─── Paragraph Topological Sort ───────────────────────────────────────────────

export function orderParagraphTypes(
  paragraphs: Record<string, ParsedParagraphType>,
): ParsedParagraphType[] {
  const sorted: ParsedParagraphType[] = []
  const visited = new Set<string>()

  function visit(name: string) {
    if (visited.has(name)) return
    visited.add(name)
    const paragraph = paragraphs[name]
    if (!paragraph) return
    for (const field of paragraph.fields) {
      if (field.field_type === 'paragraph') {
        const ref = (field.ui_component as { ref: string }).ref
        visit(ref)
      }
    }
    sorted.push(paragraph)
  }

  for (const name of Object.keys(paragraphs)) visit(name)
  return sorted
}

// ─── Junction Table Generation ────────────────────────────────────────────────

function generateJunctionTables(registry: SchemaRegistry): string {
  const tables: string[] = []

  // Content and taxonomy types both own many-to-many fields; each needs its
  // link tables. Paragraph types do not get them (not yet supported).
  const owners = [
    ...Object.values(registry.content_types),
    ...Object.values(registry.taxonomy_types),
  ]
  for (const owner of owners) {
    const leftVar = tableNameToVarName(owner.db.table_name)

    for (const jt of owner.db.junction_tables) {
      const varName = tableNameToVarName(jt.table_name)
      const rightVar = tableNameToVarName(jt.right_table)

      const orderLine = jt.order_column
        ? `    order: s.integer('order').notNull().default(0),`
        : null

      const leftFk = explicitForeignKeyName(jt.table_name, jt.left_column, owner.db.table_name, 'id')
      const rightFk = explicitForeignKeyName(jt.table_name, jt.right_column, jt.right_table, 'id')
      // A foreign key whose drizzle name passes 63 characters is named in the
      // constraint callback; a shorter one keeps its inline `.references(...)`.

      const def = [
        `export const ${varName} = s.pgTable(`,
        `  '${jt.table_name}',`,
        `  {`,
        `    ${jt.left_column}: s.uuid('${jt.left_column}')`,
        ...(leftFk !== null
          ? [`      .notNull(),`]
          : [`      .notNull()`, `      .references(() => ${leftVar}.id, { onDelete: 'cascade' }),`]),
        `    ${jt.right_column}: s.uuid('${jt.right_column}')`,
        ...(rightFk !== null
          ? [`      .notNull(),`]
          : [`      .notNull()`, `      .references(() => ${rightVar}.id, { onDelete: 'cascade' }),`]),
        ...(orderLine ? [orderLine] : []),
        `  },`,
        `  (table) => ({`,
        `    pair: s.unique('${linkUniqueName(jt.table_name)}').on(table.${jt.left_column}, table.${jt.right_column}),`,
        ...(leftFk !== null ? [foreignKeyEntry(jt.left_column, leftFk, `${leftVar}.id`, 'cascade')] : []),
        ...(rightFk !== null ? [foreignKeyEntry(jt.right_column, rightFk, `${rightVar}.id`, 'cascade')] : []),
        `  })`,
        `)`,
      ].join('\n')

      tables.push(def)
    }
  }

  if (tables.length === 0) return ''

  return (
    '// ─── Junction Tables ─────────────────────────────────────────────────────────\n' +
    tables.join('\n\n')
  )
}

// ─── generateSchemaFile ───────────────────────────────────────────────────────

export function generateSchemaFile(registry: SchemaRegistry): string {
  const sections: string[] = [generateFileHeader(), SYSTEM_TABLES_SECTION]

  const taxonomyTypes = Object.values(registry.taxonomy_types)
  if (taxonomyTypes.length > 0) {
    const header =
      '// ─── Taxonomy Types ──────────────────────────────────────────────────────────'
    const defs = taxonomyTypes.map((t) =>
      generateTableDef(
        t.db.table_name,
        tableNameToVarName(t.db.table_name),
        t.system_fields,
        t.fields,
      ),
    )
    sections.push(header + '\n' + defs.join('\n\n'))
  }

  const paragraphTypes = orderParagraphTypes(registry.paragraph_types)
  if (paragraphTypes.length > 0) {
    const header =
      '// ─── Paragraph Types ─────────────────────────────────────────────────────────'
    const defs = paragraphTypes.map((p) =>
      generateTableDef(
        p.db.table_name,
        tableNameToVarName(p.db.table_name),
        p.system_fields,
        p.fields,
      ),
    )
    sections.push(header + '\n' + defs.join('\n\n'))
  }

  const contentTypes = Object.values(registry.content_types)
  if (contentTypes.length > 0) {
    const header =
      '// ─── Content Types ───────────────────────────────────────────────────────────'
    const defs = contentTypes.map((c) =>
      generateTableDef(
        c.db.table_name,
        tableNameToVarName(c.db.table_name),
        c.system_fields,
        c.fields,
      ),
    )
    sections.push(header + '\n' + defs.join('\n\n'))
  }

  const junctionSection = generateJunctionTables(registry)
  if (junctionSection) sections.push(junctionSection)

  return sections.join('\n\n')
}
