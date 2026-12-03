import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { SqliteStorage } from '../src/storage/sqlite'
import type { NewItem } from '../../shared/storage/types'
import type { SrsSeedConfig, SrsStage } from '../../shared/types'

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

describe('SqliteStorage', () => {
  let storage: SqliteStorage
  let stages: Record<string, SrsStage[]>

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:')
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
    assert.ok(stage, `missing ${dataset} stage ${position}`)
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
    assert.ok(row)
    assert.deepEqual(row.readings, ['ga'])
    assert.deepEqual(row.meanings, ['go'])
    assert.equal(row.srs_state, 'new')
    assert.equal(row.srs_stage_id, null)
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

  it('updates SRS state and available_at, including null available_at', async () => {
    const id = await storage.insertItem(item('korean', '가'))
    await storage.updateItem(id, {
      srs_state: 'learning',
      srs_stage_id: stageId('korean', 2),
      available_at: 123,
    })
    const updated = await storage.getItem(id)
    assert.equal(updated?.srs_state, 'learning')
    assert.equal(updated?.srs_stage_id, stageId('korean', 2))
    assert.equal(updated?.available_at, 123)
    await storage.updateItem(id, { available_at: null })
    assert.equal((await storage.getItem(id))?.available_at, null)
  })

  it('updates many items in one call', async () => {
    const first = await storage.insertItem(item('korean', '가'))
    const second = await storage.insertItem(item('korean', '나'))

    await storage.updateItems([
      { id: first, patch: { ...learning('korean', 1), available_at: 100 } },
      { id: second, patch: { ...learning('korean', 2), available_at: 200 } },
    ])

    assert.equal((await storage.getItem(first))?.srs_stage_id, stageId('korean', 1))
    assert.equal((await storage.getItem(first))?.available_at, 100)
    assert.equal((await storage.getItem(second))?.srs_stage_id, stageId('korean', 2))
    assert.equal((await storage.getItem(second))?.available_at, 200)
  })

  it('queries due, new, and per-dataset items in SQLite', async () => {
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

    assert.deepEqual(
      (await storage.dueItems('korean', 100, 10)).map(row => row.id),
      [dueFirst, dueSooner, dueLater]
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
      await storage.insertItem(
        item('korean', `due-${index}`, { ...learning('korean', 0), available_at: 1 })
      )
    }
    await storage.insertItem(item('korean', 'fresh'))

    assert.deepEqual(await storage.dueItems('korean', 100, -1), [])
    assert.deepEqual(await storage.dueItems('korean', 100, Number.NaN), [])
    assert.deepEqual(await storage.newItems('korean', -1), [])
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
    assert.ok(korean)
    assert.equal(korean.total, 4)
    assert.equal(korean.newCount, 1)
    assert.equal(korean.burned, 1)
    assert.equal(korean.due, 1)
    assert.equal(korean.stageCounts.get(stageId('korean', 0)), 1)
    assert.equal(korean.stageCounts.get(stageId('korean', 1)), 1)

    const japanese = stats.find(entry => entry.dataset === 'japanese')
    assert.ok(japanese)
    assert.equal(japanese.total, 1)
    assert.equal(japanese.burned, 0)
    assert.equal(japanese.due, 1)
    assert.equal(japanese.stageCounts.get(stageId('japanese', 0)), 1)
  })

  it('creates and updates stages with a bumped config version', async () => {
    const before = await storage.getSrsConfig('korean')
    assert.ok(before)

    const added = await storage.createSrsStage('korean', {
      name: 'Four',
      interval: 4 * HOUR,
      color: 'blue',
    })
    assert.equal(added.stages.length, 4)
    assert.ok(added.version > before.version)
    const last = added.stages[3]
    assert.equal(last.position, 3)
    assert.equal(last.name, 'Four')

    const updated = await storage.updateSrsStage('korean', last.id, {
      name: 'Four (slow)',
      interval: 8 * HOUR,
    })
    const changed = updated.stages.find(stage => stage.id === last.id)
    assert.equal(changed?.name, 'Four (slow)')
    assert.equal(changed?.interval, 8 * HOUR)
    assert.equal(changed?.color, 'blue')
  })

  it('reports stage impact and moves items when a stage is deleted', async () => {
    const first = await storage.insertItem(
      item('korean', 'moved', { ...learning('korean', 1), available_at: 10 })
    )
    await storage.insertItem(item('korean', 'other', { ...learning('korean', 0) }))

    const impact = await storage.srsStageImpact('korean', stageId('korean', 1), 100)
    assert.deepEqual(impact, { learning: 1, due: 1 })

    const config = await storage.deleteSrsStage('korean', stageId('korean', 1), {
      action: 'move',
      targetStageId: stageId('korean', 2),
    })
    assert.equal(config.stages.length, 2)
    assert.deepEqual(
      config.stages.map(stage => [stage.position, stage.name]),
      [
        [0, 'One'],
        [1, 'Three'],
      ]
    )
    assert.equal((await storage.getItem(first))?.srs_stage_id, stageId('korean', 2))
  })

  it('burns or resets items when a stage is deleted', async () => {
    const burned = await storage.insertItem(item('korean', 'burn', { ...learning('korean', 1) }))
    const reset = await storage.insertItem(
      item('japanese', 'reset', { ...learning('japanese', 1), available_at: 5 })
    )

    await storage.deleteSrsStage('korean', stageId('korean', 1), { action: 'burn' })
    await storage.deleteSrsStage('japanese', stageId('japanese', 1), { action: 'reset-new' })

    const burnedRow = await storage.getItem(burned)
    assert.equal(burnedRow?.srs_state, 'burned')
    assert.equal(burnedRow?.srs_stage_id, null)
    assert.equal(burnedRow?.available_at, null)

    const resetRow = await storage.getItem(reset)
    assert.equal(resetRow?.srs_state, 'new')
    assert.equal(resetRow?.srs_stage_id, null)
    assert.equal(resetRow?.available_at, null)
  })

  it('moves the lapse reset target when the reset stage is deleted', async () => {
    const before = await storage.getSrsConfig('korean')
    assert.ok(before)
    assert.equal(before.lapse.resetTo, before.stages[0].id)

    const after = await storage.deleteSrsStage('korean', before.stages[0].id, {
      action: 'burn',
    })
    assert.equal(after.lapse.resetTo, before.stages[1].id)
  })

  it('rejects deleting the last stage', async () => {
    await storage.deleteSrsStage('korean', stageId('korean', 1), { action: 'burn' })
    await storage.deleteSrsStage('korean', stageId('korean', 2), { action: 'burn' })
    await assert.rejects(
      () => storage.deleteSrsStage('korean', stageId('korean', 0), { action: 'burn' }),
      /last SRS stage/
    )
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

    assert.equal(inserted, 1)
    assert.equal(await storage.countItems('korean'), 1)
    assert.equal(await storage.countItems('japanese'), 1)
    assert.equal((await storage.listReviews()).length, 0)
    assert.ok(await storage.getItem(otherId))
    assert.equal((await storage.listItems('korean'))[0].characters, 'new')
    assert.equal((await storage.getSrsConfig('korean'))?.stages.length, 3)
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
    assert.equal(reviews.length, 1)
    assert.equal(reviews[0].correct, true)
    assert.equal(reviews[0].srs_stage_name, 'One')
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

    assert.equal(await storage.countItems('korean'), 0)
    assert.equal(await storage.countItems('japanese'), 1)
    assert.equal((await storage.listReviews()).length, 0)
    assert.ok(await storage.getItem(japanese))
    assert.equal(await storage.getSrsConfig('korean'), null)
    assert.ok(await storage.getSrsConfig('japanese'))
  })
})
