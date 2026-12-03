import { describe, it, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DatasetConfig } from '@shared/types'
import { FsDatasetSource } from '../src/datasets/fs-source'

const DATASET: DatasetConfig = {
  id: 'test',
  name: 'Test',
  file: 'test.json',
  type: 'vocabulary',
  mode: 'srs',
  language: 'ko',
}

describe('FsDatasetSource', () => {
  let dir: string
  let source: FsDatasetSource

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srs-source-'))
    source = new FsDatasetSource(dir)
  })

  beforeEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
  })

  after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('treats a missing registry as no datasets', async () => {
    assert.deepEqual(await source.list(), [])
  })

  it('reads the registry and a deck file', async () => {
    fs.writeFileSync(path.join(dir, 'datasets.json'), JSON.stringify([DATASET]))
    fs.writeFileSync(
      path.join(dir, DATASET.file),
      JSON.stringify([
        {
          type: 'vocabulary',
          characters: '가',
          readings: ['ga'],
          meanings: ['go'],
          level: 1,
          audio: null,
        },
      ])
    )

    assert.deepEqual(await source.list(), [DATASET])
    const items = await source.items(DATASET)
    assert.equal(items.length, 1)
    assert.equal(items[0].characters, '가')
  })

  it('treats a missing deck file as no items', async () => {
    assert.deepEqual(await source.items({ ...DATASET, file: 'missing.json' }), [])
  })

  it('starts empty when the registry is malformed', async () => {
    fs.writeFileSync(path.join(dir, 'datasets.json'), 'not json[')
    assert.deepEqual(await source.list(), [])
  })

  it('rejects a deck that is not a JSON array', async () => {
    fs.writeFileSync(path.join(dir, DATASET.file), JSON.stringify({ characters: '가' }))
    await assert.rejects(() => source.items(DATASET), /JSON array/)
  })
})
