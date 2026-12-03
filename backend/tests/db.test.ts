import { describe, it, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type {
  DatasetConfig,
  DatasetSummary,
  ItemType,
  SrsSeedConfig,
  SrsStage,
} from '@shared/types'
import * as grading from '../../shared/domain/grading'
import { FsDatasetSource } from '../src/datasets/fs-source'
import { SqliteStorage } from '../src/storage/sqlite'
import { SrsService } from '../../shared/service/srs-service'

const HOUR = 60 * 60 * 1000
const TEST_SEED: SrsSeedConfig = {
  stages: [
    { name: 'One', interval: 1 * HOUR },
    { name: 'Two', interval: 2 * HOUR },
    { name: 'Three', interval: 3 * HOUR },
    { name: 'Four', interval: 4 * HOUR },
  ],
  lapseResetPosition: 0,
  lapseDelay: 10 * 60 * 1000,
  newLabel: 'New',
  burnedLabel: 'Burned',
}
const TMP_DB = path.join(os.tmpdir(), `srs-db-${process.pid}-${Date.now()}.sqlite`)
const DATA_DIR = path.join(import.meta.dirname, '..', '..', 'data')
const TEST_DATASET = 'test-words'

let storage: SqliteStorage
let service: SrsService
let testStages: SrsStage[]

before(async () => {
  storage = new SqliteStorage(TMP_DB)
  service = new SrsService(storage, new FsDatasetSource(DATA_DIR))
  await service.init()
})

after(async () => {
  try {
    await service.close()
  } catch (_) {}
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(TMP_DB + suffix, { force: true })
    } catch (_) {}
  }
})

beforeEach(async () => {
  await storage.clear()
  await storage.seedSrsConfig(TEST_DATASET, TEST_SEED)
  testStages = (await storage.getSrsConfig(TEST_DATASET))?.stages ?? []
})

describe('parseReadings', () => {
  it('returns stored readings', () => {
    assert.deepEqual(grading.parseReadings({ readings: ['g', 'k'] }), ['g', 'k'])
  })
  it('returns [] for missing/null readings', () => {
    assert.deepEqual(grading.parseReadings({}), [])
    assert.deepEqual(grading.parseReadings({ readings: null }), [])
  })
})

describe('SrsService.init() seeds the datasets from the datasets.json registry', () => {
  it('seeds every declared dataset (0 if its file is missing)', async () => {
    const datasetsFile = path.join(DATA_DIR, 'datasets.json')
    if (!fs.existsSync(datasetsFile)) {
      // No registry -> no datasets, so nothing to seed.
      assert.equal((await service.datasets()).length, 0)
      return
    }
    await service.init()
    const registry = JSON.parse(fs.readFileSync(datasetsFile, 'utf8')) as DatasetConfig[]
    const summaries = await service.datasets()

    assert.equal(summaries.length, registry.length)
    for (const declared of registry) {
      const summary = summaries.find(s => s.id === declared.id)
      assert.ok(summary, `seeded dataset '${declared.id}'`)
      const file = path.join(DATA_DIR, declared.file)
      const expected = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).length : 0
      assert.equal(summary.total, expected, `total for '${declared.id}'`)
    }
  })
})

describe('item queries', () => {
  function insertRow(
    row: {
      dataset?: string
      type?: ItemType
      level?: number
      characters?: string
      readings?: string[]
      meanings?: string[]
      audio?: string | null
      srsState?: 'new' | 'learning' | 'burned'
      stagePosition?: number
      available_at?: number | null
    } = {}
  ): Promise<number> {
    const {
      dataset = TEST_DATASET,
      type = 'vocabulary',
      level = 1,
      characters = '가',
      readings = [],
      meanings = [],
      audio = null,
      srsState = 'new',
      stagePosition,
      available_at = null,
    } = row
    return storage.insertItem({
      dataset,
      type,
      level,
      characters,
      readings,
      meanings,
      audio,
      srs_state: srsState,
      srs_stage_id: srsState === 'learning' ? (testStages[stagePosition ?? 0]?.id ?? null) : null,
      available_at,
      created_at: Date.now(),
    })
  }

  it('newItems returns unlearned items ordered by level then id', async () => {
    await insertRow({ characters: 'ㄱ', level: 3 })
    await insertRow({ characters: 'ㄴ', level: 1 })
    await insertRow({ characters: 'ㄷ', level: 2 })
    await insertRow({ characters: 'ㄹ', level: 1, srsState: 'learning', stagePosition: 2 })

    const rows = await service.newItems(5, TEST_DATASET)
    assert.equal(rows.length, 3)
    assert.ok(rows.every(r => r.srs_state === 'new'))
    // Level 1 (ㄴ) before level 2 (ㄷ) before level 3 (ㄱ)
    assert.deepEqual(
      rows.map(r => r.characters),
      ['ㄴ', 'ㄷ', 'ㄱ']
    )
  })

  it('newItems respects the limit', async () => {
    for (let i = 0; i < 10; i++) {
      await insertRow({ characters: `w${i}`, level: 1 })
    }
    assert.equal((await service.newItems(4, TEST_DATASET)).length, 4)
  })

  it('practiceItems returns all items for a dataset ordered by id', async () => {
    const a = await insertRow({ dataset: 'hangul', type: 'character', characters: 'ㅏ' })
    const b = await insertRow({ dataset: 'hangul', type: 'character', characters: 'ㅓ' })
    await insertRow({ dataset: TEST_DATASET, characters: '가' }) // other dataset => excluded
    const rows = await service.practiceItems('hangul')
    assert.deepEqual(
      rows.map(r => r.id),
      [a, b]
    )
  })

  it('dueItems returns only past-due, non-burned, learned items', async () => {
    const now = Date.now()
    const pastDue = await insertRow({
      characters: '가',
      srsState: 'learning',
      stagePosition: 1,
      available_at: now - 1000,
    })
    await insertRow({
      characters: '나',
      srsState: 'learning',
      stagePosition: 2,
      available_at: now + 60_000,
    }) // future => not due
    await insertRow({ characters: '다', available_at: now - 1000 }) // new => not due
    await insertRow({ characters: '라', srsState: 'burned', available_at: now - 1000 }) // burned => not due

    const rows = await service.dueItems(20, TEST_DATASET)
    assert.deepEqual(
      rows.map(r => r.id),
      [pastDue]
    )
  })
})

describe('addVocab / replaceVocab / stats', () => {
  it('addVocab inserts a new vocabulary row and returns its id', async () => {
    const id = await service.addVocab({
      characters: '가',
      meanings: ['To go'],
      readings: ['ga'],
      level: 2,
      dataset: TEST_DATASET,
    })
    const row = await storage.getItem(id)
    assert.ok(row)
    assert.equal(row.characters, '가')
    assert.deepEqual(grading.parseMeanings(row), ['To go'])
    assert.deepEqual(grading.parseReadings(row), ['ga'])
    assert.equal(row.type, 'vocabulary')
    assert.equal(row.dataset, TEST_DATASET)
    assert.equal(row.srs_state, 'new')
    assert.equal(row.srs_stage_id, null)
  })

  it('replaceVocab clears old words + reviews and inserts the new list', async () => {
    const oldId = await service.addVocab({
      characters: '가는',
      meanings: ['Old'],
      readings: ['gada'],
      dataset: TEST_DATASET,
    })
    await storage.insertReview({
      item_id: oldId,
      dataset: TEST_DATASET,
      question_type: 'reading',
      input: 'gada',
      correct: true,
      srs_state_after: 'new',
      srs_stage_id: null,
      srs_stage_name: 'New',
      answered_at: Date.now(),
    })

    const n = await service.replaceVocab(
      [
        {
          type: 'vocabulary',
          characters: '갑',
          meanings: ['A'],
          readings: ['gap'],
          level: 1,
          audio: null,
        },
        {
          type: 'vocabulary',
          characters: '만',
          meanings: ['B'],
          readings: ['man'],
          level: 2,
          audio: null,
        },
      ],
      TEST_DATASET
    )
    assert.equal(n, 2)
    const remaining = (await storage.listItems(TEST_DATASET)).length
    const reviews = (await storage.listReviews()).length
    assert.equal(remaining, 2)
    assert.equal(reviews, 0)
  })

  it('datasets/stats report new, learning, due and burned counts', async () => {
    // datasets()/stats() only report configured (registered) datasets, so scope
    // the assertions to a dataset that actually exists in the registry.
    const datasetsFile = path.join(DATA_DIR, 'datasets.json')
    if (!fs.existsSync(datasetsFile)) {
      return
    }
    const registry = JSON.parse(fs.readFileSync(datasetsFile, 'utf8')) as DatasetConfig[]
    const target = registry.find(d => d.mode === 'srs') || registry[0]
    if (!target) {
      return
    }

    const now = Date.now()
    const config = await service.srsConfigFor(target.id)
    const insert = (
      chars: string,
      state: 'new' | 'learning' | 'burned',
      stagePosition: number | null,
      avail: number | null
    ) =>
      storage.insertItem({
        dataset: target.id,
        type: 'vocabulary',
        level: 1,
        characters: chars,
        readings: [],
        meanings: [],
        audio: null,
        srs_state: state,
        srs_stage_id:
          state === 'learning' && stagePosition !== null
            ? (config.stages[stagePosition]?.id ?? null)
            : null,
        available_at: avail,
        created_at: now,
      })

    await insert('new1', 'new', null, null)
    await insert('new2', 'new', null, null)
    await insert('learn1', 'learning', 0, now - 1000) // due
    await insert('learn2', 'learning', 1, now - 1000) // due
    await insert('learn3', 'learning', 2, now + 60000) // not due yet
    await insert('burn', 'burned', null, now - 1000) // burned

    const s = await service.stats()
    const words = s.datasets.find(d => d.id === target.id) as DatasetSummary
    assert.ok(words, 'stats include the registered dataset')
    assert.equal(words.total, 6)
    assert.equal(words.new, 2)
    assert.equal(words.learning, 3)
    assert.equal(words.burned, 1)
    assert.equal(words.due, 2)
    // stage distribution: 0->1, 1->1, 2->1, rest 0
    const stage0 = words.stages?.find(st => st.stage === 0)
    const stage1 = words.stages?.find(st => st.stage === 1)
    assert.equal(stage0?.count, 1)
    assert.equal(stage1?.count, 1)
  })
})
