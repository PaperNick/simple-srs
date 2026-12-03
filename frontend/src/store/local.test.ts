import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import type { DatasetSource } from '@shared/datasets'
import type { DatasetConfig, DatasetItem } from '@shared/types'
import { IndexedDbStorage } from '../storage/indexeddb'
import { LocalStore } from './local'

const NOW = 1_700_000_000_000

const PRACTICE: DatasetConfig = {
  id: 'hangul',
  name: 'Hangul Alphabet',
  language: 'ko',
  file: 'korean/hangul.json',
  mode: 'practice',
  type: 'character',
}

const SRS: DatasetConfig = {
  id: 'korean-words',
  name: 'Korean Words',
  language: 'ko',
  file: 'korean/words.json',
  mode: 'srs',
  type: 'vocabulary',
}

const CUSTOM: DatasetConfig = {
  id: 'custom-srs',
  name: 'Custom SRS',
  language: 'ko',
  file: 'korean/custom.json',
  mode: 'srs',
  type: 'vocabulary',
  srs: {
    stages: [
      { name: 'Hangul 1', interval: '1h', category: 'apprentice' },
      { name: 'Hangul 2', interval: '2h', category: 'guru' },
    ],
    labels: { burned: 'Done' },
  },
}

const DECKS: Record<string, DatasetItem[]> = {
  hangul: [
    { type: 'character', characters: 'ㄱ', readings: ['g', 'k'], level: 1, audio: null },
    { type: 'character', characters: 'ㄴ', readings: ['n'], level: 1, audio: null },
  ],
  'korean-words': [
    {
      type: 'vocabulary',
      characters: '가다',
      readings: ['gada'],
      meanings: ['to go'],
      level: 1,
      audio: null,
    },
    {
      type: 'vocabulary',
      characters: '오다',
      readings: ['oda'],
      meanings: ['to come'],
      level: 1,
      audio: null,
    },
  ],
  'custom-srs': [
    {
      type: 'vocabulary',
      characters: '가',
      readings: ['ga'],
      meanings: ['go'],
      level: 1,
      audio: null,
    },
  ],
}

class MemorySource implements DatasetSource {
  async list(): Promise<DatasetConfig[]> {
    return [PRACTICE, SRS, CUSTOM]
  }

  async items(dataset: DatasetConfig): Promise<DatasetItem[]> {
    return DECKS[dataset.id] ?? []
  }
}

let databaseCounter = 0
let storage: IndexedDbStorage | null = null

function newStorage(name?: string): IndexedDbStorage {
  return new IndexedDbStorage(name ?? `simple-srs-local-test-${databaseCounter++}`)
}

afterEach(async () => {
  await storage?.close()
  storage = null
})

describe('LocalStore', () => {
  it('seeds built-in datasets and reports dashboard summaries', async () => {
    storage = newStorage()
    const store = new LocalStore(storage, new MemorySource(), () => NOW)

    const { datasets } = await store.getDatasets()
    expect(datasets.map(dataset => [dataset.id, dataset.total])).toEqual([
      ['hangul', 2],
      ['korean-words', 2],
      ['custom-srs', 1],
    ])
    expect(datasets.find(dataset => dataset.id === 'korean-words')).toMatchObject({
      new: 2,
      learning: 0,
      due: 0,
      burned: 0,
    })
  })

  it('runs the lesson, review grading, and scheduling flow without HTTP', async () => {
    storage = newStorage()
    const store = new LocalStore(storage, new MemorySource(), () => NOW)

    const lesson = await store.startLesson(SRS.id)
    expect(lesson.items.map(item => item.characters)).toEqual(['가다', '오다'])

    const learned = await store.completeLesson(lesson.items.map(item => item.id))
    expect(learned.learned).toBe(2)

    const review = await store.startReview(SRS.id)
    expect(review.due).toHaveLength(2)

    const answer = await store.reviewAnswer(review.due[0].id, 'gada', 'reading')
    expect(answer.correct).toBe(true)
    expect(answer.expected).toBe('gada')
    expect(answer.item).toMatchObject({ srs_stage: 0, stage_name: 'Apprentice I', burned: false })

    const schedule = await store.reviewSchedule(review.due[0].id, true)
    expect(schedule.item).toMatchObject({
      srs_stage: 1,
      stage_name: 'Apprentice II',
      burned: false,
    })

    const after = await store.getDatasets()
    expect(after.datasets.find(dataset => dataset.id === SRS.id)).toMatchObject({
      learning: 2,
      due: 1,
    })
  })

  it('uses a custom SRS ladder from the dataset config', async () => {
    storage = newStorage()
    const store = new LocalStore(storage, new MemorySource(), () => NOW)

    const lesson = await store.startLesson(CUSTOM.id)
    await store.completeLesson(lesson.items.map(item => item.id))

    const review = await store.startReview(CUSTOM.id)
    const answer = await store.reviewAnswer(review.due[0].id, 'ga', 'reading')
    expect(answer.item).toMatchObject({ srs_stage: 0, stage_name: 'Hangul 1' })

    const advanced = await store.reviewSchedule(review.due[0].id, true)
    expect(advanced.item).toMatchObject({ srs_stage: 1, stage_name: 'Hangul 2' })

    const burned = await store.reviewSchedule(review.due[0].id, true)
    expect(burned.item).toMatchObject({ srs_stage: 2, stage_name: 'Done', burned: true })

    const { datasets } = await store.getDatasets()
    expect(datasets.find(dataset => dataset.id === CUSTOM.id)).toMatchObject({
      burned: 1,
      stages: [
        { stage: 0, name: 'Hangul 1', count: 0, category: 'apprentice' },
        { stage: 1, name: 'Hangul 2', count: 0, category: 'guru' },
      ],
    })
  })

  it('grades practice answers with the shared domain logic', async () => {
    storage = newStorage()
    const store = new LocalStore(storage, new MemorySource(), () => NOW)

    const { items } = await store.getPracticeItems(PRACTICE.id)
    const [giyeok] = items

    expect(await store.practiceAnswer(giyeok.id, 'g')).toEqual({
      correct: true,
      accepted: ['g', 'k'],
    })
    expect(await store.practiceAnswer(giyeok.id, 'zzz')).toEqual({
      correct: false,
      accepted: ['g', 'k'],
    })
  })

  it('persists items and reviews across a reopen', async () => {
    const name = `simple-srs-local-reopen-${databaseCounter++}`
    storage = newStorage(name)
    const first = new LocalStore(storage, new MemorySource(), () => NOW)

    const lesson = await first.startLesson(SRS.id)
    await first.completeLesson(lesson.items.map(item => item.id))
    await first.reviewAnswer(lesson.items[0].id, 'gada', 'reading')
    await first.reviewSchedule(lesson.items[0].id, true)
    await storage.close()

    storage = newStorage(name)
    const second = new LocalStore(storage, new MemorySource(), () => NOW)
    const { datasets } = await second.getDatasets()
    expect(datasets.find(dataset => dataset.id === SRS.id)).toMatchObject({
      total: 2,
      learning: 2,
    })
  })
})
