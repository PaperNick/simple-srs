import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { BURNED_STAGE, STAGES, stageName } from '../../shared/domain/srs'
import type { DatasetSource } from '../../shared/datasets/types'
import { SrsService } from '../../shared/service/srs-service'
import { SqliteStorage } from '../src/storage/sqlite'

const HOUR = 60 * 60 * 1000

const EMPTY_SOURCE: DatasetSource = {
  async list() {
    return []
  },
  async items() {
    return []
  },
}

describe('stageName', () => {
  it('labels unlearned items without throwing', () => {
    assert.equal(stageName(-1), 'New')
  })

  it('names learned and burned stages', () => {
    assert.equal(stageName(0), 'Apprentice I')
    assert.equal(stageName(BURNED_STAGE), 'Burned')
  })
})

describe('scheduleAfterAnswer', () => {
  let storage: SqliteStorage
  let service: SrsService

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:')
    service = new SrsService(storage, EMPTY_SOURCE)
    await service.init(false)
  })

  afterEach(async () => {
    await storage.close()
  })

  async function insert(stage: number): Promise<number> {
    return storage.insertItem({
      dataset: null,
      type: 'vocabulary',
      level: 1,
      characters: '가',
      readings: [],
      meanings: [],
      audio: null,
      srs_stage: stage,
      available_at: Date.now(),
      created_at: Date.now(),
    })
  }

  it('advances one stage on a correct answer and schedules the next review', async () => {
    const id = await insert(0)
    const r = await service.scheduleAfterAnswer({ id, srs_stage: 0 }, true)
    assert.equal(r.stage, 1)
    assert.equal(r.stageName, 'Apprentice II')
    assert.equal(r.burned, false)
    // available_at = now + STAGES[1].interval (4h)
    assert.ok(Math.abs((r.availableAt ?? 0) - Date.now() - 4 * HOUR) < 5000)
    assert.equal((await storage.getItem(id))?.srs_stage, 1)
  })

  it('drops to Apprentice I on a wrong answer', async () => {
    const id = await insert(5)
    const r = await service.scheduleAfterAnswer({ id, srs_stage: 5 }, false)
    assert.equal(r.stage, 0)
    assert.equal(r.stageName, 'Apprentice I')
    assert.equal((await storage.getItem(id))?.srs_stage, 0)
  })

  it('burns on the final correct answer (terminal state)', async () => {
    const last = STAGES.length - 1 // 7 (Enlightened)
    const id = await insert(last)
    const r = await service.scheduleAfterAnswer({ id, srs_stage: last }, true)
    assert.equal(r.stage, BURNED_STAGE)
    assert.equal(r.stageName, 'Burned')
    assert.equal(r.burned, true)
    assert.equal(r.availableAt, null)
    assert.equal((await storage.getItem(id))?.available_at, null)
  })

  it('never burns above the terminal stage', async () => {
    const last = STAGES.length - 1
    const id = await insert(last)
    const r = await service.scheduleAfterAnswer({ id, srs_stage: last }, true)
    assert.ok(r.stage <= BURNED_STAGE)
  })
})
