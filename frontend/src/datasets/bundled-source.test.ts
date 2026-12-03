import { describe, expect, it, vi } from 'vitest'
import { BundledDatasetSource } from './bundled-source'
import type { DatasetConfig } from '@shared/types'

const dataset: DatasetConfig = {
  id: 'hangul',
  name: 'Hangul Alphabet',
  language: 'ko',
  file: 'korean/hangul.json',
  mode: 'practice',
  type: 'character',
}

/** A tiny fetch stand-in backed by a URL -> body map. */
function fetchFrom(files: Record<string, unknown>) {
  return vi.fn(async (url: string) => {
    if (!(url in files)) {
      return new Response('not found', { status: 404 })
    }
    return new Response(JSON.stringify(files[url]), { status: 200 })
  })
}

describe('BundledDatasetSource', () => {
  it('reads the registry and decks from the app base path', async () => {
    const fetchImpl = fetchFrom({
      '/simple-srs/content/datasets.json': [dataset],
      '/simple-srs/content/korean/hangul.json': [{ characters: 'ㄱ' }],
    })
    const source = new BundledDatasetSource('/simple-srs/', fetchImpl)

    expect(await source.list()).toEqual([dataset])
    expect(await source.items(dataset)).toEqual([{ characters: 'ㄱ' }])
    expect(fetchImpl).toHaveBeenCalledWith('/simple-srs/content/datasets.json')
    expect(fetchImpl).toHaveBeenCalledWith('/simple-srs/content/korean/hangul.json')
  })

  it('normalizes a base path without a trailing slash', async () => {
    const fetchImpl = fetchFrom({
      '/simple-srs/content/datasets.json': [],
    })
    const source = new BundledDatasetSource('/simple-srs', fetchImpl)

    await source.list()
    expect(fetchImpl).toHaveBeenCalledWith('/simple-srs/content/datasets.json')
  })

  it('caches the registry between calls', async () => {
    const fetchImpl = fetchFrom({
      '/content/datasets.json': [dataset],
    })
    const source = new BundledDatasetSource('/', fetchImpl)

    await source.list()
    await source.list()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('treats a missing registry or deck as empty', async () => {
    const source = new BundledDatasetSource('/', fetchFrom({}))
    expect(await source.list()).toEqual([])
    expect(await source.items(dataset)).toEqual([])
  })

  it('rejects a deck that is not an array', async () => {
    const source = new BundledDatasetSource(
      '/',
      fetchFrom({ '/content/korean/hangul.json': { items: [] } })
    )
    await expect(source.items(dataset)).rejects.toThrow(/must be a JSON array/)
  })

  it('fetches absolute dataset file URLs directly', async () => {
    const fetchImpl = fetchFrom({
      'https://cdn.example.com/deck.json': [{ characters: 'あ' }],
    })
    const source = new BundledDatasetSource('/', fetchImpl)

    expect(await source.items({ ...dataset, file: 'https://cdn.example.com/deck.json' })).toEqual([
      { characters: 'あ' },
    ])
  })
})
