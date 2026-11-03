/**
 * JSON helpers shared by the world engine and the assertion interpreter.
 * Fixture state, tool arguments and responses are plain JSON values.
 */

import { isDeepStrictEqual } from 'node:util'

/** A dotted path, or an array of keys when a key itself contains a dot or slash. */
export type JsonPath = string | readonly string[]

export const pathKeys = (path: JsonPath): readonly string[] =>
  typeof path === 'string' ? path.split('.') : path

export const formatPath = (path: JsonPath): string =>
  typeof path === 'string' ? path : JSON.stringify(path)

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const readPath = (root: unknown, path: JsonPath): { found: boolean; value: unknown } => {
  let current: unknown = root
  for (const key of pathKeys(path)) {
    if (Array.isArray(current) && /^\d+$/u.test(key)) {
      const index = Number(key)
      if (index >= current.length) return { found: false, value: undefined }
      current = current[index]
    } else if (isRecord(current) && Object.hasOwn(current, key)) {
      current = current[key]
    } else return { found: false, value: undefined }
  }
  return { found: true, value: current }
}

export const jsonEqual = (left: unknown, right: unknown): boolean => isDeepStrictEqual(left, right)

/**
 * Structural containment: every key of an object pattern must match, every
 * element of an array pattern must match some actual element, and scalars must
 * be identical. Extra actual keys and elements are allowed.
 */
export const matchesPattern = (actual: unknown, pattern: unknown): boolean => {
  if (Array.isArray(pattern)) {
    return Array.isArray(actual) && pattern.every((expected) => actual.some((value) => matchesPattern(value, expected)))
  }
  if (isRecord(pattern)) {
    return isRecord(actual) && Object.entries(pattern).every(([key, expected]) =>
      Object.hasOwn(actual, key) && matchesPattern(actual[key], expected))
  }
  return Object.is(actual, pattern)
}

/** Every string leaf of a JSON value, including object keys. */
export const stringLeaves = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(stringLeaves)
  if (isRecord(value)) return Object.entries(value).flatMap(([key, entry]) => [key, ...stringLeaves(entry)])
  return []
}

export const cloneJson = <T>(value: T): T => structuredClone(value)
