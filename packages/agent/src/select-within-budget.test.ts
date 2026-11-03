import { test } from 'node:test'
import assert from 'node:assert/strict'

import { selectWithinBudget } from './select-within-budget.js'

type Line = { id: string; tokens: number; score: number }
const lines: Line[] = [
  { id: 'a', tokens: 40, score: 0.9 },
  { id: 'b', tokens: 80, score: 0.8 },
  { id: 'c', tokens: 30, score: 0.2 },
  { id: 'd', tokens: 20, score: 0.7 },
]

test('keeps whole items in caller order and continues past one that does not fit', () => {
  const selection = selectWithinBudget(lines, { budgetTokens: 100, estimate: (line) => line.tokens })
  assert.deepEqual(selection.kept.map((line) => line.id), ['a', 'c', 'd'])
  assert.deepEqual(selection.omitted.map(({ item, reason }) => [item.id, reason]), [['b', 'budget']])
  assert.equal(selection.tokens, 90)
})

test('a score floor omits items before they cost anything', () => {
  const selection = selectWithinBudget(lines, {
    budgetTokens: 100, estimate: (line) => line.tokens, minScore: 0.5, score: (line) => line.score,
  })
  assert.deepEqual(selection.kept.map((line) => line.id), ['a', 'd'])
  assert.deepEqual(selection.omitted.map(({ item, reason }) => [item.id, reason]), [['b', 'budget'], ['c', 'floor']])
  assert.equal(selection.tokens, 60)
})

test('base tokens count toward the budget and can leave room for nothing', () => {
  const some = selectWithinBudget(lines, { budgetTokens: 100, baseTokens: 70, estimate: (line) => line.tokens })
  assert.deepEqual(some.kept.map((line) => line.id), ['c'])
  assert.equal(some.tokens, 100)
  const none = selectWithinBudget(lines, { budgetTokens: 10, estimate: (line) => line.tokens })
  assert.deepEqual(none.kept, [])
  assert.equal(none.omitted.length, lines.length)
  assert.equal(none.tokens, 0)
})

test('estimate sees the selection so far, so a whole-render counter stays exact', () => {
  const render = (kept: readonly Line[]): number => 10 + kept.reduce((sum, line) => sum + line.tokens + 1, 0)
  const selection = selectWithinBudget(lines, {
    budgetTokens: 100, baseTokens: render([]), estimate: (line, kept) => render([...kept, line]) - render(kept),
  })
  assert.equal(selection.tokens, render(selection.kept))
  assert.ok(selection.tokens <= 100)
})

test('rejects invalid budgets, estimates and a floor without a score', () => {
  assert.throws(() => selectWithinBudget(lines, { budgetTokens: -1, estimate: () => 1 }), RangeError)
  assert.throws(() => selectWithinBudget(lines, { budgetTokens: Number.NaN, estimate: () => 1 }), RangeError)
  assert.throws(() => selectWithinBudget(lines, { budgetTokens: 10, estimate: () => -1 }), RangeError)
  assert.throws(() => selectWithinBudget(lines, { budgetTokens: 10, estimate: () => 1, minScore: 0.5 }), TypeError)
})
