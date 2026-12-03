import fs from 'node:fs'
import path from 'node:path'
import { SrsService } from '../../shared/service/srs-service'
import { FsDatasetSource } from './datasets/fs-source'
import { SqliteStorage } from './storage/sqlite'

const DATA_DIR = process.env.DATA_DIR || path.join(import.meta.dirname, '..', '..', 'data')

/** Resolve the SQLite path lazily so tests can point SIMPLE_SRS_DB at a temp file. */
function dbPath(): string {
  return process.env.SIMPLE_SRS_DB || path.join(DATA_DIR, 'simple_srs.sqlite')
}

/**
 * Composition root: open the SQLite-backed service and seed registered decks.
 *
 * Keeping this file free of application logic means the storage adapter and
 * service stay independently testable.
 */
export async function open(seedDatasets = true): Promise<SrsService> {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true })
  }

  const storage = new SqliteStorage(dbPath())
  const service = new SrsService(storage, new FsDatasetSource(DATA_DIR))
  try {
    await service.init(seedDatasets)
  } catch (error) {
    await service.close()
    throw error
  }
  return service
}
