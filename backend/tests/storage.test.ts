import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { SqliteStorage } from '../src/storage/sqlite'
import type { NewItem } from '../../shared/storage/types'

describe('SqliteStorage', () => {
  let storage: SqliteStorage

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:')
    await storage.init()
  })

  afterEach(async () => {
    await storage.close()
  })

  function item(dataset: string, characters: string, overrides: Partial<NewItem> = {}): NewItem {
    return {
      dataset,
      type: 'vocabulary',
      level: 1,
      characters,
      readings: ['ga'],
      meanings: ['go'],
      audio: null,
      srs_stage: -1,
      available_at: null,
      created_at: 1,
      ...overrides,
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

  it('pages dataset items in insertion order', async () => {
    await storage.insertItems([
      item('korean', '가'),
      item('korean', '나'),
      item('korean', '다'),
      item('korean', '라'),
    ])

    assert.deepEqual(
      (await storage.listItems('korean', { offset: 1, limit: 2 })).map(row => row.characters),
      ['나', '다']
    )
    assert.deepEqual(
      (await storage.listItems('korean', { offset: 3 })).map(row => row.characters),
      ['라']
    )
    const all = await storage.listItems('korean')
    assert.deepEqual(
      (await storage.listItems('korean', { afterId: all[1].id, limit: 2 })).map(
        row => row.characters
      ),
      ['다', '라']
    )
    assert.deepEqual(await storage.listItems('korean', { limit: 0 }), [])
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

  it('queries due, new, and per-dataset items in SQLite', async () => {
    const dueLater = await storage.insertItem(
      item('korean', '가', { srs_stage: 0, available_at: 20 })
    )
    const dueSooner = await storage.insertItem(
      item('korean', '나', { srs_stage: 1, available_at: 10 })
    )
    await storage.insertItem(item('korean', '다', { srs_stage: 3, available_at: 1 }))
    const fresh = await storage.insertItem(item('korean', '라', { srs_stage: -1 }))
    await storage.insertItem(item('japanese', 'あ', { srs_stage: 0, available_at: 1 }))

    assert.deepEqual(
      (await storage.dueItems('korean', 100, 3, 10)).map(row => row.id),
      [dueSooner, dueLater]
    )
    assert.deepEqual(
      (await storage.newItems('korean', 10)).map(row => row.id),
      [fresh]
    )
    assert.deepEqual(
      (await storage.listItems('korean')).map(row => row.characters),
      ['가', '나', '다', '라']
    )
  })

  it('clamps negative or non-finite limits instead of returning unlimited rows', async () => {
    for (let index = 0; index < 5; index++) {
      await storage.insertItem(item('korean', `due-${index}`, { srs_stage: 0, available_at: 1 }))
    }
    await storage.insertItem(item('korean', 'fresh', { srs_stage: -1 }))

    assert.deepEqual(await storage.dueItems('korean', 100, 3, -1), [])
    assert.deepEqual(await storage.dueItems('korean', 100, 3, Number.NaN), [])
    assert.deepEqual(await storage.newItems('korean', -1), [])
    await assert.rejects(() => storage.dueItems('korean', 100, 1.5, 10), /burnedStage/)
  })

  it('aggregates dataset statistics without loading items', async () => {
    await storage.insertItem(item('korean', 'new', { srs_stage: -1 }))
    await storage.insertItem(item('korean', 'due', { srs_stage: 0, available_at: 10 }))
    await storage.insertItem(item('korean', 'future', { srs_stage: 1, available_at: 200 }))
    await storage.insertItem(item('korean', 'burned', { srs_stage: 3 }))
    await storage.insertItem(item('japanese', 'other', { srs_stage: 0, available_at: 10 }))
    // Stale item above the current ladder must not count as due.
    await storage.insertItem(item('japanese', 'stale', { srs_stage: 5, available_at: 10 }))

    const stats = await storage.datasetStatistics(
      100,
      new Map([
        ['korean', 3],
        ['japanese', 2],
      ])
    )
    const korean = stats.find(entry => entry.dataset === 'korean')
    assert.ok(korean)
    assert.equal(korean.total, 4)
    assert.equal(korean.newCount, 1)
    assert.equal(korean.burned, 1)
    assert.equal(korean.due, 1)
    assert.deepEqual(korean.stageCounts, [1, 1, 0])

    const japanese = stats.find(entry => entry.dataset === 'japanese')
    assert.ok(japanese)
    assert.equal(japanese.total, 2)
    assert.equal(japanese.burned, 0)
    assert.equal(japanese.due, 1)
    assert.deepEqual(japanese.stageCounts, [1, 0])
  })

  it('replaces a dataset atomically and leaves other datasets alone', async () => {
    const oldId = await storage.insertItem(item('korean', 'old'))
    const otherId = await storage.insertItem(item('japanese', 'other'))
    await storage.insertReview({
      item_id: oldId,
      dataset: 'korean',
      question_type: 'reading',
      input: 'ga',
      correct: true,
      srs_stage_after: 0,
      answered_at: 10,
    })

    const inserted = await storage.replaceDataset('korean', [item('korean', 'new')])

    assert.equal(inserted, 1)
    assert.equal(await storage.countItems('korean'), 1)
    assert.equal(await storage.countItems('japanese'), 1)
    assert.equal((await storage.listReviews()).length, 0)
    assert.ok(await storage.getItem(otherId))
    assert.equal((await storage.listItems('korean'))[0].characters, 'new')
  })

  it('rolls back a failed dataset replacement', async () => {
    await storage.insertItem(item('korean', 'old'))
    const invalid = { ...item('korean', 'bad'), characters: null as unknown as string }

    await assert.rejects(() => storage.replaceDataset('korean', [item('korean', 'new'), invalid]))
    assert.deepEqual(
      (await storage.listItems('korean')).map(row => row.characters),
      ['old']
    )
  })

  it('stores reviews with boolean correctness', async () => {
    const id = await storage.insertItem(item('korean', '가'))
    await storage.insertReview({
      item_id: id,
      dataset: 'korean',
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
      dataset: 'korean',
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
