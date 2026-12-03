import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { SqliteStorage } from '../src/storage/sqlite'

describe('SqliteStorage', () => {
  let storage: SqliteStorage

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:')
    await storage.init()
  })

  afterEach(async () => {
    await storage.close()
  })

  function item(dataset: string, characters: string) {
    return {
      dataset,
      type: 'vocabulary' as const,
      level: 1,
      characters,
      readings: ['ga'],
      meanings: ['go'],
      audio: null,
      srs_stage: -1,
      available_at: null,
      created_at: 1,
    }
  }

  it('round-trips items with decoded readings/meanings', async () => {
    const id = await storage.insertItem(item('korean', '가'))
    const row = await storage.getItem(id)
    assert.ok(row)
    assert.deepEqual(row.readings, ['ga'])
    assert.deepEqual(row.meanings, ['go'])
    assert.equal(row.srs_stage, -1)
  })

  it('counts and filters items by dataset', async () => {
    await storage.insertItems([item('korean', '가'), item('korean', '나'), item('japanese', 'あ')])
    assert.equal(await storage.countItems('korean'), 2)
    assert.deepEqual(
      (await storage.listItems('korean')).map(row => row.characters),
      ['가', '나']
    )
  })

  it('updates stage and available_at, including null available_at', async () => {
    const id = await storage.insertItem(item('korean', '가'))
    await storage.updateItem(id, { srs_stage: 2, available_at: 123 })
    assert.equal((await storage.getItem(id))?.srs_stage, 2)
    assert.equal((await storage.getItem(id))?.available_at, 123)
    await storage.updateItem(id, { available_at: null })
    assert.equal((await storage.getItem(id))?.available_at, null)
  })

  it('updates many items in one call', async () => {
    const first = await storage.insertItem(item('korean', '가'))
    const second = await storage.insertItem(item('korean', '나'))

    await storage.updateItems([
      { id: first, patch: { srs_stage: 1, available_at: 100 } },
      { id: second, patch: { srs_stage: 3, available_at: 200 } },
    ])

    assert.equal((await storage.getItem(first))?.srs_stage, 1)
    assert.equal((await storage.getItem(first))?.available_at, 100)
    assert.equal((await storage.getItem(second))?.srs_stage, 3)
    assert.equal((await storage.getItem(second))?.available_at, 200)
  })

  it('stores reviews with boolean correctness', async () => {
    const id = await storage.insertItem(item('korean', '가'))
    await storage.insertReview({
      item_id: id,
      question_type: 'reading',
      input: 'ga',
      correct: true,
      srs_stage_after: 0,
      answered_at: 10,
    })
    const reviews = await storage.listReviews(id)
    assert.equal(reviews.length, 1)
    assert.equal(reviews[0].correct, true)
  })

  it('deletes a dataset and its reviews but leaves other datasets', async () => {
    const korean = await storage.insertItem(item('korean', '가'))
    const japanese = await storage.insertItem(item('japanese', 'あ'))
    await storage.insertReview({
      item_id: korean,
      question_type: 'reading',
      input: 'ga',
      correct: true,
      srs_stage_after: 0,
      answered_at: 10,
    })

    await storage.deleteDataset('korean')

    assert.equal(await storage.countItems('korean'), 0)
    assert.equal(await storage.countItems('japanese'), 1)
    assert.equal((await storage.listReviews()).length, 0)
    assert.ok(await storage.getItem(japanese))
  })
})
