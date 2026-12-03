import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SRS_CONFIG,
  burnedStage,
  parseDuration,
  resolveSrsConfig,
  stageName,
} from '../../shared/domain/srs'
import type { DatasetConfig, DatasetSrsConfig, SrsStageCategory } from '../../shared/types'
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

const CUSTOM_DATASET: DatasetConfig = {
  id: 'custom',
  name: 'Custom',
  language: 'ko',
  file: 'custom.json',
  mode: 'srs',
  type: 'vocabulary',
  srs: {
    stages: [
      { name: 'One', interval: '1h' },
      { name: 'Two', interval: '2h' },
    ],
    lapse: { resetTo: 0, delay: '5m' },
    labels: { new: 'Fresh', burned: 'Done' },
  },
}

const CUSTOM_SOURCE: DatasetSource = {
  async list() {
    return [CUSTOM_DATASET]
  },
  async items() {
    return []
  },
}

describe('duration parsing', () => {
  it('parses supported units', () => {
    assert.equal(parseDuration('500ms'), 500)
    assert.equal(parseDuration('10m'), 10 * 60 * 1000)
    assert.equal(parseDuration('4h'), 4 * HOUR)
    assert.equal(parseDuration('1d'), 24 * HOUR)
    assert.equal(parseDuration('2w'), 14 * 24 * HOUR)
  })

  it('rejects invalid durations', () => {
    assert.throws(() => parseDuration('4'), /Invalid SRS interval/)
    assert.throws(() => parseDuration('0h'), /greater than zero/)
  })
})

describe('resolveSrsConfig', () => {
  it('falls back to the built-in ladder when no config is provided', () => {
    assert.equal(resolveSrsConfig(), DEFAULT_SRS_CONFIG)
    assert.equal(resolveSrsConfig({ stages: [] }), DEFAULT_SRS_CONFIG)
  })

  it('resolves custom stages and labels', () => {
    const config = resolveSrsConfig(CUSTOM_DATASET.srs)
    assert.equal(config.stages.length, 2)
    assert.equal(config.stages[1].interval, 2 * HOUR)
    assert.equal(stageName(config, -1), 'Fresh')
    assert.equal(stageName(config, 2), 'Done')
  })

  it('normalizes names, labels, and categories from untrusted JSON', () => {
    const config = resolveSrsConfig({
      stages: [
        { name: '  ', interval: '1h', category: 'guru' },
        {
          name: ' Two ',
          interval: '2h',
          category: 'bogus' as SrsStageCategory,
        },
      ],
      labels: { new: '  ', burned: ' Done ' },
    })
    assert.equal(config.stages[0].name, 'Stage 1')
    assert.equal(config.stages[0].category, 'guru')
    assert.equal(config.stages[1].name, 'Two')
    assert.equal(config.stages[1].category, undefined)
    assert.equal(config.labels.new, 'New')
    assert.equal(config.labels.burned, 'Done')
  })

  it('treats a non-array stages value as absent', () => {
    const malformed = { stages: 'nope' } as unknown as DatasetSrsConfig
    assert.equal(resolveSrsConfig(malformed), DEFAULT_SRS_CONFIG)
  })

  it('rejects an out-of-range lapse reset', () => {
    assert.throws(
      () => resolveSrsConfig({ stages: [{ name: 'One', interval: '1h' }], lapse: { resetTo: 1 } }),
      /lapse\.resetTo/
    )
  })
})

describe('stageName', () => {
  it('labels unlearned items without throwing', () => {
    assert.equal(stageName(DEFAULT_SRS_CONFIG, -1), 'New')
  })

  it('names learned and burned stages', () => {
    assert.equal(stageName(DEFAULT_SRS_CONFIG, 0), 'Apprentice I')
    assert.equal(stageName(DEFAULT_SRS_CONFIG, burnedStage(DEFAULT_SRS_CONFIG)), 'Burned')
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

  async function insert(stage: number, dataset: string | null = null): Promise<number> {
    return storage.insertItem({
      dataset,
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
    const r = await service.scheduleAfterAnswer({ id, dataset: null, srs_stage: 0 }, true)
    assert.equal(r.stage, 1)
    assert.equal(r.stageName, 'Apprentice II')
    assert.equal(r.burned, false)
    // available_at = now + DEFAULT_SRS_CONFIG.stages[1].interval (4h)
    assert.ok(Math.abs((r.availableAt ?? 0) - Date.now() - 4 * HOUR) < 5000)
    assert.equal((await storage.getItem(id))?.srs_stage, 1)
  })

  it('drops to Apprentice I on a wrong answer', async () => {
    const id = await insert(5)
    const r = await service.scheduleAfterAnswer({ id, dataset: null, srs_stage: 5 }, false)
    assert.equal(r.stage, 0)
    assert.equal(r.stageName, 'Apprentice I')
    assert.equal((await storage.getItem(id))?.srs_stage, 0)
  })

  it('burns on the final correct answer (terminal state)', async () => {
    const last = DEFAULT_SRS_CONFIG.stages.length - 1 // 7 (Enlightened)
    const id = await insert(last)
    const r = await service.scheduleAfterAnswer({ id, dataset: null, srs_stage: last }, true)
    assert.equal(r.stage, burnedStage(DEFAULT_SRS_CONFIG))
    assert.equal(r.stageName, 'Burned')
    assert.equal(r.burned, true)
    assert.equal(r.availableAt, null)
    assert.equal((await storage.getItem(id))?.available_at, null)
  })

  it('never burns above the terminal stage', async () => {
    const last = DEFAULT_SRS_CONFIG.stages.length - 1
    const id = await insert(last)
    const r = await service.scheduleAfterAnswer({ id, dataset: null, srs_stage: last }, true)
    assert.ok(r.stage <= burnedStage(DEFAULT_SRS_CONFIG))
  })
})

describe('per-dataset SRS config', () => {
  let storage: SqliteStorage
  let service: SrsService

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:')
    service = new SrsService(storage, CUSTOM_SOURCE)
    await service.init(false)
  })

  afterEach(async () => {
    await storage.close()
  })

  async function insert(stage: number): Promise<number> {
    return storage.insertItem({
      dataset: CUSTOM_DATASET.id,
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

  it('uses the dataset ladder instead of the default', async () => {
    const id = await insert(0)
    const r = await service.scheduleAfterAnswer(
      { id, dataset: CUSTOM_DATASET.id, srs_stage: 0 },
      true
    )
    assert.equal(r.stage, 1)
    assert.equal(r.stageName, 'Two')
    assert.ok(Math.abs((r.availableAt ?? 0) - Date.now() - 2 * HOUR) < 5000)
  })

  it('uses the dataset lapse settings', async () => {
    const id = await insert(1)
    const r = await service.scheduleAfterAnswer(
      { id, dataset: CUSTOM_DATASET.id, srs_stage: 1 },
      false
    )
    assert.equal(r.stage, 0)
    assert.equal(r.stageName, 'One')
    assert.ok(Math.abs((r.availableAt ?? 0) - Date.now() - 5 * 60 * 1000) < 5000)
  })

  it('burns after the dataset final stage', async () => {
    const id = await insert(1)
    const r = await service.scheduleAfterAnswer(
      { id, dataset: CUSTOM_DATASET.id, srs_stage: 1 },
      true
    )
    assert.equal(r.stage, 2)
    assert.equal(r.stageName, 'Done')
    assert.equal(r.burned, true)
    assert.equal(r.availableAt, null)
  })
})
