import Database from 'better-sqlite3'
import type { ItemType, QuestionType } from '@shared/types'
import type {
  ItemPatch,
  ItemUpdate,
  NewItem,
  NewReview,
  ReviewRecord,
  StoredItem,
  Storage,
} from '../../../shared/storage/types'

type DB = Database.Database

interface ItemRow {
  id: number
  dataset: string | null
  type: string
  level: number
  characters: string
  readings: string
  meanings: string | null
  audio: string | null
  srs_stage: number
  available_at: number | null
  created_at: number
}

interface ReviewRow {
  id: number
  item_id: number
  question_type: string
  input: string | null
  correct: number
  srs_stage_after: number
  answered_at: number
}

// Rows per multi-row INSERT; kept under SQLite's 32766 bound-parameter limit.
const BULK_INSERT_CHUNK = 500

const ITEM_COLUMNS =
  'dataset, type, level, characters, readings, meanings, audio, srs_stage, available_at, created_at'

/**
 * SQLite implementation of the Storage port.
 *
 * All methods are async to match the port, but better-sqlite3 itself is
 * synchronous, so each call resolves immediately.
 */
export class SqliteStorage implements Storage {
  private readonly db: DB

  constructor(path: string) {
    this.db = new Database(path)
  }

  async init(): Promise<void> {
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS items (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        type         TEXT    NOT NULL,
        dataset      TEXT,
        level        INTEGER NOT NULL DEFAULT 1,
        characters   TEXT    NOT NULL,
        readings     TEXT    NOT NULL,
        meanings     TEXT,
        audio        TEXT,
        srs_stage    INTEGER NOT NULL DEFAULT -1,
        available_at INTEGER,
        created_at   INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_items_due ON items (available_at);
      CREATE INDEX IF NOT EXISTS idx_items_stage ON items (srs_stage);
      CREATE INDEX IF NOT EXISTS idx_items_type ON items (type);
      CREATE INDEX IF NOT EXISTS idx_items_dataset ON items (dataset);

      CREATE TABLE IF NOT EXISTS reviews (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id         INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        question_type   TEXT    NOT NULL,
        input           TEXT,
        correct         INTEGER NOT NULL,
        srs_stage_after INTEGER NOT NULL,
        answered_at     INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reviews_item ON reviews (item_id);
    `)
  }

  async close(): Promise<void> {
    this.db.close()
  }

  async countItems(dataset: string): Promise<number> {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM items WHERE dataset = ?')
      .get(dataset) as { n: number }
    return row.n
  }

  async listItems(dataset?: string): Promise<StoredItem[]> {
    const rows = (
      dataset
        ? this.db.prepare('SELECT * FROM items WHERE dataset = ? ORDER BY id ASC').all(dataset)
        : this.db.prepare('SELECT * FROM items ORDER BY id ASC').all()
    ) as ItemRow[]
    return rows.map(toStoredItem)
  }

  async getItem(id: number): Promise<StoredItem | undefined> {
    const row = this.db.prepare('SELECT * FROM items WHERE id = ?').get(id) as ItemRow | undefined
    return row ? toStoredItem(row) : undefined
  }

  async insertItem(item: NewItem): Promise<number> {
    const info = this.db
      .prepare(`INSERT INTO items (${ITEM_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(...itemParams(item))
    return Number(info.lastInsertRowid)
  }

  async insertItems(items: NewItem[]): Promise<number> {
    if (items.length === 0) {
      return 0
    }

    const insert = this.db.transaction((rows: NewItem[]) => {
      let inserted = 0
      for (let start = 0; start < rows.length; start += BULK_INSERT_CHUNK) {
        const chunk = rows.slice(start, start + BULK_INSERT_CHUNK)
        const placeholders = chunk.map(() => '(?,?,?,?,?,?,?,?,?,?)').join(', ')
        const params: unknown[] = []
        for (const row of chunk) {
          params.push(...itemParams(row))
        }
        this.db.prepare(`INSERT INTO items (${ITEM_COLUMNS}) VALUES ${placeholders}`).run(...params)
        inserted += chunk.length
      }
      return inserted
    })

    return insert(items)
  }

  async updateItem(id: number, patch: ItemPatch): Promise<void> {
    this.applyUpdate(id, patch)
  }

  async updateItems(updates: ItemUpdate[]): Promise<void> {
    if (updates.length === 0) {
      return
    }

    const apply = this.db.transaction((rows: ItemUpdate[]) => {
      for (const row of rows) {
        this.applyUpdate(row.id, row.patch)
      }
    })
    apply(updates)
  }

  async deleteDataset(dataset: string): Promise<void> {
    const remove = this.db.transaction((id: string) => {
      this.db
        .prepare('DELETE FROM reviews WHERE item_id IN (SELECT id FROM items WHERE dataset = ?)')
        .run(id)
      this.db.prepare('DELETE FROM items WHERE dataset = ?').run(id)
    })
    remove(dataset)
  }

  async insertReview(review: NewReview): Promise<void> {
    this.db
      .prepare(
        `
        INSERT INTO reviews (item_id, question_type, input, correct, srs_stage_after, answered_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `
      )
      .run(
        review.item_id,
        review.question_type,
        review.input,
        review.correct ? 1 : 0,
        review.srs_stage_after,
        review.answered_at
      )
  }

  async listReviews(itemId?: number): Promise<ReviewRecord[]> {
    const rows = (
      itemId === undefined
        ? this.db.prepare('SELECT * FROM reviews ORDER BY id ASC').all()
        : this.db.prepare('SELECT * FROM reviews WHERE item_id = ? ORDER BY id ASC').all(itemId)
    ) as ReviewRow[]
    return rows.map(toReviewRecord)
  }

  async clear(): Promise<void> {
    const clear = this.db.transaction(() => {
      this.db.prepare('DELETE FROM reviews').run()
      this.db.prepare('DELETE FROM items').run()
    })
    clear()
  }

  private applyUpdate(id: number, patch: ItemPatch): void {
    const fields: string[] = []
    const values: unknown[] = []

    if (patch.srs_stage !== undefined) {
      fields.push('srs_stage = ?')
      values.push(patch.srs_stage)
    }
    if (patch.available_at !== undefined) {
      fields.push('available_at = ?')
      values.push(patch.available_at)
    }
    if (fields.length === 0) {
      return
    }

    this.db.prepare(`UPDATE items SET ${fields.join(', ')} WHERE id = ?`).run(...values, id)
  }
}

function itemParams(item: NewItem): unknown[] {
  return [
    item.dataset,
    item.type,
    item.level || 1,
    item.characters,
    JSON.stringify(item.readings || []),
    JSON.stringify(item.meanings || []),
    item.audio || null,
    item.srs_stage ?? -1,
    item.available_at ?? null,
    item.created_at,
  ]
}

function toStoredItem(row: ItemRow): StoredItem {
  return {
    id: row.id,
    dataset: row.dataset,
    type: row.type as ItemType,
    level: row.level,
    characters: row.characters,
    readings: parseJsonArray(row.readings),
    meanings: parseJsonArray(row.meanings),
    audio: row.audio,
    srs_stage: row.srs_stage,
    available_at: row.available_at,
    created_at: row.created_at,
  }
}

function toReviewRecord(row: ReviewRow): ReviewRecord {
  return {
    id: row.id,
    item_id: row.item_id,
    question_type: row.question_type as QuestionType,
    input: row.input ?? '',
    correct: row.correct !== 0,
    srs_stage_after: row.srs_stage_after,
    answered_at: row.answered_at,
  }
}

function parseJsonArray(value: string | null): string[] {
  try {
    const parsed = JSON.parse(value || '[]')
    return Array.isArray(parsed) ? (parsed as string[]) : []
  } catch {
    return []
  }
}
