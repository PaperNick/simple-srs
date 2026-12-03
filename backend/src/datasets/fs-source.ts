import fs from 'node:fs'
import path from 'node:path'
import type { DatasetConfig, DatasetItem } from '@shared/types'
import type { DatasetSource } from '@shared/datasets'

/**
 * Reads the dataset registry and deck files from the local `data/` directory.
 *
 * Missing files mean "no data" (the server can run with an empty registry), but
 * malformed JSON is a real error and is allowed to surface during startup.
 */
export class FsDatasetSource implements DatasetSource {
  constructor(private readonly dataDir: string) {}

  async list(): Promise<DatasetConfig[]> {
    const registry = this.readTextFile('datasets.json')
    if (registry === null) {
      return []
    }

    try {
      const parsed: unknown = JSON.parse(registry)
      return Array.isArray(parsed) ? (parsed as DatasetConfig[]) : []
    } catch {
      // A broken registry should not prevent the app from starting empty.
      return []
    }
  }

  async items(dataset: DatasetConfig): Promise<DatasetItem[]> {
    const content = this.readTextFile(dataset.file)
    if (content === null) {
      return []
    }

    const parsed: unknown = JSON.parse(content)
    if (!Array.isArray(parsed)) {
      throw new Error(`Dataset '${dataset.id}' must be a JSON array`)
    }
    return parsed as DatasetItem[]
  }

  private readTextFile(relativePath: string): string | null {
    const file = path.join(this.dataDir, relativePath)
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  }
}
