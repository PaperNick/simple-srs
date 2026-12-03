import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IndexedDbStorage } from './indexeddb'
import type { NewItem } from '@shared/storage/types'

let databaseCounter = 0

describe('IndexedDbStorage', () => {
  let storage: IndexedDbStorage

  beforeEach(async () => {
    storage = new IndexedDbStorage(`simple-srs-test-${databaseCounter++}`)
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
    expect(row).toBeDefined()
    expect(row?.readings).toEqual(['ga'])
    expect(row?.meanings).toEqual(['go'])
    expect(row?.srs_stage).toBe(-1)
  })

  it('counts and filters items by dataset', async () => {
    await storage.insertItems([item('korean', '가'), item('korean', '나'), item('japanese', 'あ')])
    expect(await storage.countItems('korean')).toBe(2)
    expect((await storage.listItems('korean')).map(row => row.characters)).toEqual(['가', '나'])
  })

  it('pages dataset items in insertion order', async () => {
    await storage.insertItems([
      item('korean', '가'),
      item('korean', '나'),
      item('korean', '다'),
      item('korean', '라'),
    ])

    expect(
      (await storage.listItems('korean', { offset: 1, limit: 2 })).map(row => row.characters)
    ).toEqual(['나', '다'])
    expect((await storage.listItems('korean', { offset: 3 })).map(row => row.characters)).toEqual([
      '라',
    ])
    const all = await storage.listItems('korean')
    expect(
      (await storage.listItems('korean', { afterId: all[1].id, limit: 2 })).map(
        row => row.characters
      )
    ).toEqual(['다', '라'])
    expect(await storage.listItems('korean', { limit: 0 })).toEqual([])
  })

  it('updates stage and available_at, including null available_at', async () => {
    const id = await storage.insertItem(item('korean', '가'))
    await storage.updateItem(id, { srs_stage: 2, available_at: 123 })
    expect((await storage.getItem(id))?.srs_stage).toBe(2)
    expect((await storage.getItem(id))?.available_at).toBe(123)
    await storage.updateItem(id, { available_at: null })
    expect((await storage.getItem(id))?.available_at).toBeNull()
  })

  it('updates many items in one call', async () => {
    const first = await storage.insertItem(item('korean', '가'))
    const second = await storage.insertItem(item('korean', '나'))

    await storage.updateItems([
      { id: first, patch: { srs_stage: 1, available_at: 100 } },
      { id: second, patch: { srs_stage: 3, available_at: 200 } },
    ])

    expect((await storage.getItem(first))?.srs_stage).toBe(1)
    expect((await storage.getItem(first))?.available_at).toBe(100)
    expect((await storage.getItem(second))?.srs_stage).toBe(3)
    expect((await storage.getItem(second))?.available_at).toBe(200)
  })

  it('queries due, new, and per-dataset items', async () => {
    const dueLater = await storage.insertItem(
      item('korean', '가', { srs_stage: 0, available_at: 20 })
    )
    const dueSooner = await storage.insertItem(
      item('korean', '나', { srs_stage: 1, available_at: 10 })
    )
    await storage.insertItem(item('korean', '다', { srs_stage: 3, available_at: 1 }))
    const fresh = await storage.insertItem(item('korean', '라', { srs_stage: -1 }))
    await storage.insertItem(item('japanese', 'あ', { srs_stage: 0, available_at: 1 }))

    expect((await storage.dueItems('korean', 100, 3, 10)).map(row => row.id)).toEqual([
      dueSooner,
      dueLater,
    ])
    expect((await storage.newItems('korean', 10)).map(row => row.id)).toEqual([fresh])
    expect((await storage.listItems('korean')).map(row => row.characters)).toEqual([
      '가',
      '나',
      '다',
      '라',
    ])
  })

  it('returns due items in due-time order and stops at the limit', async () => {
    await storage.insertItems([
      item('korean', 'late', { srs_stage: 0, available_at: 30 }),
      item('korean', 'early', { srs_stage: 2, available_at: 10 }),
      item('korean', 'middle', { srs_stage: 1, available_at: 20 }),
      item('korean', 'future', { srs_stage: 0, available_at: 999 }),
      item('japanese', 'other', { srs_stage: 0, available_at: 1 }),
    ])

    expect((await storage.dueItems('korean', 100, 3, 2)).map(row => row.characters)).toEqual([
      'early',
      'middle',
    ])
  })

  it('returns new items in level/id order and stops at the limit', async () => {
    await storage.insertItems([
      item('korean', 'level-3', { level: 3 }),
      item('korean', 'level-1-first', { level: 1 }),
      item('korean', 'level-2', { level: 2 }),
      item('korean', 'level-1-second', { level: 1 }),
      item('japanese', 'other'),
    ])

    expect((await storage.newItems('korean', 2)).map(row => row.characters)).toEqual([
      'level-1-first',
      'level-1-second',
    ])
  })

  it('clamps negative or non-finite limits instead of returning unlimited rows', async () => {
    for (let index = 0; index < 5; index++) {
      await storage.insertItem(item('korean', `due-${index}`, { srs_stage: 0, available_at: 1 }))
    }
    await storage.insertItem(item('korean', 'fresh', { srs_stage: -1 }))

    expect(await storage.dueItems('korean', 100, 3, -1)).toEqual([])
    expect(await storage.dueItems('korean', 100, 3, Number.NaN)).toEqual([])
    expect(await storage.newItems('korean', -1)).toEqual([])
    await expect(storage.dueItems('korean', 100, 1.5, 10)).rejects.toThrow(/burnedStage/)
  })

  it('aggregates dataset statistics', async () => {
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
    expect(korean).toBeDefined()
    expect(korean?.total).toBe(4)
    expect(korean?.newCount).toBe(1)
    expect(korean?.burned).toBe(1)
    expect(korean?.due).toBe(1)
    expect(korean?.stageCounts).toEqual([1, 1, 0])

    const japanese = stats.find(entry => entry.dataset === 'japanese')
    expect(japanese).toBeDefined()
    expect(japanese?.total).toBe(2)
    expect(japanese?.burned).toBe(0)
    expect(japanese?.due).toBe(1)
    expect(japanese?.stageCounts).toEqual([1, 0])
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

    expect(inserted).toBe(1)
    expect(await storage.countItems('korean')).toBe(1)
    expect(await storage.countItems('japanese')).toBe(1)
    expect(await storage.listReviews()).toHaveLength(0)
    expect(await storage.getItem(otherId)).toBeDefined()
    expect((await storage.listItems('korean'))[0].characters).toBe('new')
  })

  it('rolls back a failed dataset replacement', async () => {
    await storage.insertItem(item('korean', 'old'))
    const invalid = {
      ...item('korean', 'bad'),
      characters: (() => 'not cloneable') as unknown as string,
    }

    await expect(
      storage.replaceDataset('korean', [item('korean', 'new'), invalid])
    ).rejects.toThrow()
    expect((await storage.listItems('korean')).map(row => row.characters)).toEqual(['old'])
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
    expect(reviews).toHaveLength(1)
    expect(reviews[0].correct).toBe(true)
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

    expect(await storage.countItems('korean')).toBe(0)
    expect(await storage.countItems('japanese')).toBe(1)
    expect(await storage.listReviews()).toHaveLength(0)
    expect(await storage.getItem(japanese)).toBeDefined()
  })
})
