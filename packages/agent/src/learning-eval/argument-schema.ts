/**
 * The JSON Schema subset fixture tools use for their public argument schemas,
 * and a validator for it. A keyword outside the subset is rejected when the
 * fixture is parsed, so an argument check can never be silently skipped.
 */

import { z } from 'zod'

import { isRecord, jsonEqual } from './json-match.js'

const JSON_TYPES = ['object', 'array', 'string', 'integer', 'number', 'boolean', 'null'] as const
type JsonType = (typeof JSON_TYPES)[number]

export type ArgumentSchema = {
  type?: JsonType | JsonType[]
  properties?: Record<string, ArgumentSchema>
  required?: string[]
  additionalProperties?: boolean
  items?: ArgumentSchema
  uniqueItems?: boolean
  const?: unknown
  enum?: unknown[]
  minimum?: number
  maximum?: number
}

const jsonType = z.enum(JSON_TYPES)

export const argumentSchemaSchema: z.ZodType<ArgumentSchema> = z.lazy(() => z.object({
  type: z.union([jsonType, z.array(jsonType).min(1)]).optional(),
  properties: z.record(argumentSchemaSchema).optional(),
  required: z.array(z.string()).optional(),
  additionalProperties: z.boolean().optional(),
  items: argumentSchemaSchema.optional(),
  uniqueItems: z.boolean().optional(),
  const: z.unknown().optional(),
  enum: z.array(z.unknown()).min(1).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
}).strict())

const typeOf = (value: unknown): JsonType | 'unknown' => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  if (typeof value === 'string' || typeof value === 'boolean') return typeof value as JsonType
  if (isRecord(value)) return 'object'
  return 'unknown'
}

const typeMatches = (value: unknown, expected: JsonType): boolean => {
  const actual = typeOf(value)
  return actual === expected || (expected === 'number' && actual === 'integer')
}

/** Returns one message per violation; an empty list means the value is valid. */
export const validateArguments = (schema: ArgumentSchema, value: unknown, at = '$'): string[] => {
  const errors: string[] = []
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!allowed.some((type) => typeMatches(value, type))) {
      return [`${at}: expected ${allowed.join(' | ')}, got ${typeOf(value)}`]
    }
  }
  if ('const' in schema && !jsonEqual(value, schema.const)) errors.push(`${at}: must equal ${JSON.stringify(schema.const)}`)
  if (schema.enum && !schema.enum.some((option) => jsonEqual(value, option))) errors.push(`${at}: not an allowed value`)
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below minimum ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above maximum ${schema.maximum}`)
  }
  if (isRecord(value)) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`${at}.${key}: required`)
    }
    for (const [key, entry] of Object.entries(value)) {
      const property = schema.properties?.[key]
      if (property) errors.push(...validateArguments(property, entry, `${at}.${key}`))
      else if (schema.additionalProperties === false) errors.push(`${at}.${key}: not allowed`)
    }
  }
  if (Array.isArray(value)) {
    const items = schema.items
    if (items) value.forEach((entry, index) => errors.push(...validateArguments(items, entry, `${at}[${index}]`)))
    if (schema.uniqueItems && value.some((entry, index) => value.findIndex((other) => jsonEqual(other, entry)) !== index)) {
      errors.push(`${at}: items must be unique`)
    }
  }
  return errors
}
