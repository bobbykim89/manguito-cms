import {
  GraphQLBoolean,
  GraphQLEnumType,
  GraphQLFloat,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLString,
  type GraphQLFieldConfigMap,
  type GraphQLOutputType,
} from 'graphql'
import { z } from 'zod'
import { DateTimeScalar } from './scalars.js'
import { isValidGraphQLName, toCamelCase, toPascalCase } from './naming.js'

type ZodDef = { type: string; format?: string; innerType?: z.ZodType; element?: z.ZodType; shape?: Record<string, z.ZodType>; entries?: Record<string, string | number> }

function defOf(schema: z.ZodType): ZodDef {
  return (schema as unknown as { _zod: { def: ZodDef } })._zod.def
}

type NullableOutput = Exclude<GraphQLOutputType, GraphQLNonNull<never>>

const WRAPPERS = new Set(['optional', 'nullable', 'default'])
const RESERVED_ENUM_VALUES = new Set(['true', 'false', 'null'])

// The first `.describe()` text found walking from the outermost wrapper in.
function descriptionOf(schema: z.ZodType): string | undefined {
  let current: z.ZodType | undefined = schema
  while (current) {
    const description = z.globalRegistry.get(current)?.description
    if (description !== undefined) return description
    const def: ZodDef = defOf(current)
    current = WRAPPERS.has(def.type) ? def.innerType : undefined
  }
  return undefined
}

/**
 * Converts a programmatic field's `returns` zod schema into a GraphQL output
 * type. Throws (at schema build time) on a zod type with no GraphQL
 * equivalent, or on a key that camelCases to an invalid or duplicate name.
 * The result is always nullable at the top level: a resolver may return null.
 */
export function graphqlTypeFromReturns(
  returns: z.ZodType,
  typeName: string,
  fieldPath: string,
  registerName: (name: string) => void
): GraphQLOutputType {
  // Returns [type, nullable]. Non-wrapped schemas are non-null by default.
  function convert(schema: z.ZodType, name: string): { type: NullableOutput; nullable: boolean } {
    const def = defOf(schema)

    if (WRAPPERS.has(def.type)) {
      return { type: convert(def.innerType as z.ZodType, name).type, nullable: true }
    }

    switch (def.type) {
      case 'string':
        return { type: def.format === 'datetime' ? DateTimeScalar : GraphQLString, nullable: false }
      case 'date':
        return { type: DateTimeScalar, nullable: false }
      case 'number':
        // Only z.int32() is guaranteed to fit a GraphQL Int. z.int() is a
        // safe integer and z.number().int() keeps its format in def.checks.
        return { type: def.format === 'int32' ? GraphQLInt : GraphQLFloat, nullable: false }
      case 'boolean':
        return { type: GraphQLBoolean, nullable: false }
      case 'enum': {
        const values = Object.values(def.entries ?? {}).map(String)
        // GraphQL forbids true, false and null as enum values, like non-identifiers,
        // and reserves names starting with __.
        if (!values.every((v) => isValidGraphQLName(v) && !RESERVED_ENUM_VALUES.has(v) && !v.startsWith('__'))) {
          return { type: GraphQLString, nullable: false }
        }
        registerName(name)
        const description = descriptionOf(schema)
        return {
          type: new GraphQLEnumType({
            name,
            ...(description !== undefined && { description }),
            values: Object.fromEntries(values.map((v) => [v, { value: v }])),
          }),
          nullable: false,
        }
      }
      case 'array': {
        const el = convert(def.element as z.ZodType, name)
        const inner = el.nullable ? el.type : new GraphQLNonNull(el.type)
        return { type: new GraphQLList(inner), nullable: false }
      }
      case 'object': {
        const shape = def.shape ?? {}
        // graphql-js only reports an empty object type when a query runs, as a
        // schema error that names no field, so name it here.
        if (Object.keys(shape).length === 0) {
          throw new Error(
            `Programmatic field ${fieldPath}: an object in returns has no keys, and a GraphQL object type needs at least one field. Add a key to it.`
          )
        }
        registerName(name)
        const fields: GraphQLFieldConfigMap<Record<string, unknown>, unknown> = {}
        for (const [key, member] of Object.entries(shape)) {
          const gqlName = toCamelCase(key)
          if (!isValidGraphQLName(gqlName)) {
            throw new Error(
              `Programmatic field ${fieldPath}: key '${key}' in returns is not a valid GraphQL field name once camelCased ('${gqlName}'). Rename the key to letters, digits and underscores, not starting with a digit.`
            )
          }
          if (gqlName in fields) {
            throw new Error(
              `Programmatic field ${fieldPath}: two keys in returns camelCase to '${gqlName}'. Rename one so their GraphQL field names differ.`
            )
          }
          const built = convert(member, name + toPascalCase(key))
          const description = descriptionOf(member)
          fields[gqlName] = {
            type: built.nullable ? built.type : new GraphQLNonNull(built.type),
            resolve: (parent) => parent[key],
            ...(description !== undefined && { description }),
          }
        }
        const description = descriptionOf(schema)
        return {
          type: new GraphQLObjectType({
            name,
            ...(description !== undefined && { description }),
            fields,
          }),
          nullable: false,
        }
      }
      default:
        throw new Error(
          `Programmatic field ${fieldPath}: zod type '${def.type}' in returns has no GraphQL equivalent. Use string, number, int32, boolean, enum, date, object or array, or remove returns to expose the field as JSON.`
        )
    }
  }

  return convert(returns, typeName).type
}
