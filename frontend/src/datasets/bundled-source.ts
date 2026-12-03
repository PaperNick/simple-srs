import type { DatasetSource } from '@shared/datasets'
import type { DatasetConfig, DatasetItem } from '@shared/types'
import { APP_BASE_URL, isAbsoluteUrl, joinBaseUrl } from '../url'

/** Minimal fetch shape used by this source; easy to fake in tests. */
export type FetchLike = (url: string) => Promise<Response>

/** Reads the built-in registry/decks bundled under `${base}content/`. */
export class BundledDatasetSource implements DatasetSource {
  private registry: Promise<DatasetConfig[]> | null = null

  constructor(
    private readonly base: string = APP_BASE_URL,
    private readonly fetchImpl: FetchLike = url => fetch(url)
  ) {}

  list(): Promise<DatasetConfig[]> {
    this.registry ??= this.fetchJson(joinBaseUrl(this.base, 'content/datasets.json'))
      .then(registry => (Array.isArray(registry) ? (registry as DatasetConfig[]) : []))
      .catch(error => {
        this.registry = null
        throw error
      })
    return this.registry
  }

  async items(dataset: DatasetConfig): Promise<DatasetItem[]> {
    const url = isAbsoluteUrl(dataset.file)
      ? dataset.file
      : joinBaseUrl(this.base, `content/${dataset.file}`)
    const content = await this.fetchJson(url)
    if (content === null) {
      return []
    }
    if (!Array.isArray(content)) {
      throw new Error(`Dataset '${dataset.id}' must be a JSON array`)
    }
    return content as DatasetItem[]
  }

  /** Parse a JSON response, treating missing files and malformed bodies as empty. */
  private async fetchJson(url: string): Promise<unknown> {
    const response = await this.fetchImpl(url)
    if (!response.ok) {
      return null
    }
    try {
      return await response.json()
    } catch {
      return null
    }
  }
}
