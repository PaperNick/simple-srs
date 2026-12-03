import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IndexedDbStorage } from './indexeddb'
import type { NewItem } from '@shared/storage/types'
import type { SrsSeedConfig, SrsStage } from '@shared/types'

const HOUR = 60 * 60 * 1000

const SEED: SrsSeedConfig = {
  stages: [
    { name: 'One', interval: 1 * HOUR, color: 'purple' },
    { name: 'Two', interval: 2 * HOUR, color: 'gold' },
    { name: 'Three', interval: 3 * HOUR, color: 'blue' },
  ],
  lapseResetPosition: 0,
  lapseDelay: 10 * 60 * 1000,
  newLabel: 'New',
  burnedLabel: 'Burned',
}

let databaseCounter = 0

describe('IndexedDbStorage', () => {
  let storage: IndexedDbStorage
  let stages: Record<string, SrsStage[]>

  beforeEach(async () => {
    storage = new IndexedDbStorage(`simple-srs-test-${databaseCounter++}`)
    await storage.init()
    stages = {}
    for (const dataset of ['korean', 'japanese']) {
      await storage.seedSrsConfig(dataset, SEED)
      stages[dataset] = (await storage.getSrsConfig(dataset))?.stages ?? []
    }
  })

  afterEach(async () => {
    await storage.close()
  })

  function stageId(dataset: string, position: number): number {
    const stage = stages[dataset][position]
    if (!stage) {
      throw new Error(`missing ${dataset} stage ${position}`)
    }
    return stage.id
  }

  function item(dataset: string, characters: string, overrides: Partial<NewItem> = {}): NewItem {
    return {
      dataset,
      type: 'vocabulary',
      level: 1,
      characters,
      readings: ['ga'],
      meanings: ['go'],
      audio: null,
      srs_state: 'new',
      srs_stage_id: null,
      available_at: null,
      created_at: 1,
      ...overrides,
    }
  }

  function learning(dataset: string, position: number): Partial<NewItem> {
    return { srs_state: 'learning', srs_stage_id: stageId(dataset, position) }
  }

  it('round-trips items with decoded readings/meanings', async () => {
    const id = await storage.insertItem(item('korean', '가'))
    const row = await storage.getItem(id)
    expect(row).toBeDefined()
    expect(row?.readings).toEqual(['ga'])
    expect(row?.meanings).toEqual(['go'])
    expect(row?.srs_state).toBe('new')
    expect(row?.srs_stage_id).toBeNull()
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

  it('filters limited dataset pages when another dataset comes first', async () => {
    await storage.insertItems([item('japanese', 'あ'), item('korean', '가'), item('korean', '나')])

    expect((await storage.listItems('korean', { limit: 1 })).map(row => row.characters)).toEqual([
      '가',
    ])
    expect(
      (await storage.listItems('korean', { offset: 1, limit: 1 })).map(row => row.characters)
    ).toEqual(['나'])
  })

  it('updates SRS state and available_at, including null available_at', async () => {
    const id = await storage.insertItem(item('korean', '가'))
    await storage.updateItem(id, {
      srs_state: 'learning',
      srs_stage_id: stageId('korean', 2),
      available_at: 123,
    })
    expect((await storage.getItem(id))?.srs_state).toBe('learning')
    expect((await storage.getItem(id))?.srs_stage_id).toBe(stageId('korean', 2))
    expect((await storage.getItem(id))?.available_at).toBe(123)
    await storage.updateItem(id, { available_at: null })
    expect((await storage.getItem(id))?.available_at).toBeNull()
  })

  it('updates many items in one call', async () => {
    const first = await storage.insertItem(item('korean', '가'))
    const second = await storage.insertItem(item('korean', '나'))

    await storage.updateItems([
      { id: first, patch: { ...learning('korean', 1), available_at: 100 } },
      { id: second, patch: { ...learning('korean', 2), available_at: 200 } },
    ])

    expect((await storage.getItem(first))?.srs_stage_id).toBe(stageId('korean', 1))
    expect((await storage.getItem(first))?.available_at).toBe(100)
    expect((await storage.getItem(second))?.srs_stage_id).toBe(stageId('korean', 2))
    expect((await storage.getItem(second))?.available_at).toBe(200)
  })

  it('queries due, new, and per-dataset items', async () => {
    const dueLater = await storage.insertItem(
      item('korean', '가', { ...learning('korean', 0), available_at: 20 })
    )
    const dueSooner = await storage.insertItem(
      item('korean', '나', { ...learning('korean', 1), available_at: 10 })
    )
    const dueFirst = await storage.insertItem(
      item('korean', '다', { ...learning('korean', 2), available_at: 1 })
    )
    const fresh = await storage.insertItem(item('korean', '라'))
    await storage.insertItem(
      item('japanese', 'あ', { ...learning('japanese', 0), available_at: 1 })
    )

    expect((await storage.dueItems('korean', 100, 10)).map(row => row.id)).toEqual([
      dueFirst,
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
      item('korean', 'late', { ...learning('korean', 0), available_at: 30 }),
      item('korean', 'early', { ...learning('korean', 2), available_at: 10 }),
      item('korean', 'middle', { ...learning('korean', 1), available_at: 20 }),
      item('korean', 'future', { ...learning('korean', 0), available_at: 999 }),
      item('japanese', 'other', { ...learning('japanese', 0), available_at: 1 }),
    ])

    expect((await storage.dueItems('korean', 100, 2)).map(row => row.characters)).toEqual([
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
      await storage.insertItem(
        item('korean', `due-${index}`, { ...learning('korean', 0), available_at: 1 })
      )
    }
    await storage.insertItem(item('korean', 'fresh'))

    expect(await storage.dueItems('korean', 100, -1)).toEqual([])
    expect(await storage.dueItems('korean', 100, Number.NaN)).toEqual([])
    expect(await storage.newItems('korean', -1)).toEqual([])
  })

  it('aggregates dataset statistics by state and stage', async () => {
    await storage.insertItem(item('korean', 'new'))
    await storage.insertItem(item('korean', 'due', { ...learning('korean', 0), available_at: 10 }))
    await storage.insertItem(
      item('korean', 'future', { ...learning('korean', 1), available_at: 200 })
    )
    await storage.insertItem(item('korean', 'burned', { srs_state: 'burned' }))
    await storage.insertItem(
      item('japanese', 'other', { ...learning('japanese', 0), available_at: 10 })
    )

    const stats = await storage.datasetStatistics(100)
    const korean = stats.find(entry => entry.dataset === 'korean')
    expect(korean).toBeDefined()
    expect(korean?.total).toBe(4)
    expect(korean?.newCount).toBe(1)
    expect(korean?.burned).toBe(1)
    expect(korean?.due).toBe(1)
    expect(korean?.stageCounts.get(stageId('korean', 0))).toBe(1)
    expect(korean?.stageCounts.get(stageId('korean', 1))).toBe(1)

    const japanese = stats.find(entry => entry.dataset === 'japanese')
    expect(japanese).toBeDefined()
    expect(japanese?.total).toBe(1)
    expect(japanese?.burned).toBe(0)
    expect(japanese?.due).toBe(1)
    expect(japanese?.stageCounts.get(stageId('japanese', 0))).toBe(1)
  })

  it('creates and updates stages with a bumped config version', async () => {
    const before = await storage.getSrsConfig('korean')
    expect(before).toBeDefined()

    const added = await storage.createSrsStage('korean', {
      name: 'Four',
      interval: 4 * HOUR,
      color: 'blue',
    })
    expect(added.stages).toHaveLength(4)
    expect(added.version).toBeGreaterThan(before?.version ?? 0)
    const last = added.stages[3]
    expect(last.position).toBe(3)
    expect(last.name).toBe('Four')

    const updated = await storage.updateSrsStage('korean', last.id, {
      name: 'Four (slow)',
      interval: 8 * HOUR,
    })
    const changed = updated.stages.find(stage => stage.id === last.id)
    expect(changed?.name).toBe('Four (slow)')
    expect(changed?.interval).toBe(8 * HOUR)
    expect(changed?.color).toBe('blue')
  })

  it('reports stage impact and moves items when a stage is deleted', async () => {
    const moved = await storage.insertItem(
      item('korean', 'moved', { ...learning('korean', 1), available_at: 10 })
    )
    await storage.insertItem(item('korean', 'other', { ...learning('korean', 0) }))

    const impact = await storage.srsStageImpact('korean', stageId('korean', 1), 100)
    expect(impact).toEqual({ learning: 1, due: 1 })

    const config = await storage.deleteSrsStage('korean', stageId('korean', 1), {
      action: 'move',
      targetStageId: stageId('korean', 2),
    })
    expect(config.stages.map(stage => [stage.position, stage.name])).toEqual([
      [0, 'One'],
      [1, 'Three'],
    ])
    expect((await storage.getItem(moved))?.srs_stage_id).toBe(stageId('korean', 2))
  })

  it('detaches reviews from a deleted stage', async () => {
    const itemId = await storage.insertItem(
      item('korean', 'reviewed', { ...learning('korean', 1), available_at: 10 })
    )
    const otherItem = await storage.insertItem(
      item('korean', 'other', { ...learning('korean', 2), available_at: 10 })
    )
    await storage.insertReview({
      item_id: itemId,
      dataset: 'korean',
      question_type: 'reading',
      input: 'ga',
      correct: true,
      srs_state_after: 'learning',
      srs_stage_id: stageId('korean', 1),
      srs_stage_name: 'Two',
      answered_at: 10,
    })
    await storage.insertReview({
      item_id: otherItem,
      dataset: 'korean',
      question_type: 'reading',
      input: 'ga',
      correct: true,
      srs_state_after: 'learning',
      srs_stage_id: stageId('korean', 2),
      srs_stage_name: 'Three',
      answered_at: 10,
    })

    await storage.deleteSrsStage('korean', stageId('korean', 1), { action: 'burn' })

    const reviews = await storage.listReviews()
    expect(reviews.find(review => review.item_id === itemId)?.srs_stage_id).toBeNull()
    expect(reviews.find(review => review.item_id === otherItem)?.srs_stage_id).toBe(
      stageId('korean', 2)
    )
  })

  it('burns or resets items when a stage is deleted', async () => {
    const burned = await storage.insertItem(item('korean', 'burn', { ...learning('korean', 1) }))
    const reset = await storage.insertItem(
      item('japanese', 'reset', { ...learning('japanese', 1), available_at: 5 })
    )

    await storage.deleteSrsStage('korean', stageId('korean', 1), { action: 'burn' })
    await storage.deleteSrsStage('japanese', stageId('japanese', 1), { action: 'reset-new' })

    expect(await storage.getItem(burned)).toMatchObject({
      srs_state: 'burned',
      srs_stage_id: null,
      available_at: null,
    })
    expect(await storage.getItem(reset)).toMatchObject({
      srs_state: 'new',
      srs_stage_id: null,
      available_at: null,
    })
  })

  it('moves the lapse reset target when the reset stage is deleted', async () => {
    const before = await storage.getSrsConfig('korean')
    expect(before).toBeDefined()
    expect(before?.lapse.resetTo).toBe(stages.korean[0].id)

    const after = await storage.deleteSrsStage('korean', stages.korean[0].id, {
      action: 'burn',
    })
    expect(after.lapse.resetTo).toBe(stages.korean[1].id)
  })

  it('rejects deleting the last stage', async () => {
    await storage.deleteSrsStage('korean', stageId('korean', 1), { action: 'burn' })
    await storage.deleteSrsStage('korean', stageId('korean', 2), { action: 'burn' })
    await expect(
      storage.deleteSrsStage('korean', stageId('korean', 0), { action: 'burn' })
    ).rejects.toThrow(/last SRS stage/)
  })

  it('replaces a dataset atomically and keeps its SRS config', async () => {
    const oldId = await storage.insertItem(item('korean', 'old'))
    const otherId = await storage.insertItem(item('japanese', 'other'))
    await storage.insertReview({
      item_id: oldId,
      dataset: 'korean',
      question_type: 'reading',
      input: 'ga',
      correct: true,
      srs_state_after: 'new',
      srs_stage_id: null,
      srs_stage_name: 'New',
      answered_at: 10,
    })

    const inserted = await storage.replaceDataset('korean', [item('korean', 'new')])

    expect(inserted).toBe(1)
    expect(await storage.countItems('korean')).toBe(1)
    expect(await storage.countItems('japanese')).toBe(1)
    expect(await storage.listReviews()).toHaveLength(0)
    expect(await storage.getItem(otherId)).toBeDefined()
    expect((await storage.listItems('korean'))[0].characters).toBe('new')
    expect((await storage.getSrsConfig('korean'))?.stages).toHaveLength(3)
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

  it('stores reviews with boolean correctness and stage snapshots', async () => {
    const id = await storage.insertItem(item('korean', '가'))
    await storage.insertReview({
      item_id: id,
      dataset: 'korean',
      question_type: 'reading',
      input: 'ga',
      correct: true,
      srs_state_after: 'learning',
      srs_stage_id: stageId('korean', 0),
      srs_stage_name: 'One',
      answered_at: 10,
    })
    const reviews = await storage.listReviews(id)
    expect(reviews).toHaveLength(1)
    expect(reviews[0].correct).toBe(true)
    expect(reviews[0].srs_stage_name).toBe('One')
  })

  it('deletes a dataset, its SRS config, and its reviews but leaves other datasets', async () => {
    const korean = await storage.insertItem(item('korean', '가'))
    const japanese = await storage.insertItem(item('japanese', 'あ'))
    await storage.insertReview({
      item_id: korean,
      dataset: 'korean',
      question_type: 'reading',
      input: 'ga',
      correct: true,
      srs_state_after: 'new',
      srs_stage_id: null,
      srs_stage_name: 'New',
      answered_at: 10,
    })

    await storage.deleteDataset('korean')

    expect(await storage.countItems('korean')).toBe(0)
    expect(await storage.countItems('japanese')).toBe(1)
    expect(await storage.listReviews()).toHaveLength(0)
    expect(await storage.getItem(japanese)).toBeDefined()
    expect(await storage.getSrsConfig('korean')).toBeNull()
    expect(await storage.getSrsConfig('japanese')).toBeDefined()
  })
})
