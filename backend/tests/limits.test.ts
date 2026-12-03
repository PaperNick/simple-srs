import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeAfterId, normalizeLimit, normalizeOffset } from '../../shared/storage/limits'

describe('pagination helpers', () => {
  it('clamps limits and offsets', () => {
    assert.equal(normalizeLimit(2.9), 2)
    assert.equal(normalizeLimit(-1), 0)
    assert.equal(normalizeLimit(Number.NaN), 0)
    assert.equal(normalizeOffset(3.7), 3)
    assert.equal(normalizeOffset(undefined), 0)
    assert.equal(normalizeOffset(-2), 0)
  })

  it('drops invalid keyset cursors', () => {
    assert.equal(normalizeAfterId(undefined), undefined)
    assert.equal(normalizeAfterId(null), undefined)
    assert.equal(normalizeAfterId(Number.NaN), undefined)
    assert.equal(normalizeAfterId(Number.POSITIVE_INFINITY), undefined)
    assert.equal(normalizeAfterId(0), 0)
    assert.equal(normalizeAfterId(42), 42)
  })
})
