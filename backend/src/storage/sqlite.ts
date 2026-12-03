import Database from 'better-sqlite3'
import type {
  ItemType,
  QuestionType,
  ResolvedSrsConfig,
  SrsSeedConfig,
  SrsStage,
  SrsStageImpact,
  SrsStageInput,
  SrsStagePatch,
  SrsStageRemoval,
  SrsState,
} from '@shared/types'
import { normalizeAfterId, normalizeLimit, normalizeOffset } from '@shared/storage'
import { NotFoundError } from '@shared/domain'
import type {
  DatasetStatistics,
  ItemPatch,
  ItemUpdate,
  ListOptions,
  NewItem,
  NewReview,
  ReviewRecord,
  StoredItem,
  Storage,
} from '../../../shared/storage/types'

type DB = Database.Database
type Statement = Database.Statement

interface ItemRow {
  id: number
  dataset: string | null
  type: string
  level: number
  characters: string
  readings: string
  meanings: string | null
  audio: string | null
  srs_state: string
  srs_stage_id: number | null
  available_at: number | null
  created_at: number
}

interface ReviewRow {
  id: number
  item_id: number
  dataset: string | null
  question_type: string
  input: string | null
  correct: number
  srs_state_after: string
  srs_stage_id: number | null
  srs_stage_name: string | null
  answered_at: number
}

interface StageCountRow {
  dataset: string
  srs_state: string
  srs_stage_id: number | null
  total: number
  due: number
}

interface SrsStageRow {
  id: number
  dataset: string
  position: number
  name: string
  interval: number
  color: string | null
}

interface SrsSettingsRow {
  dataset: string
  lapse_reset_stage_id: number | null
  lapse_delay: number
  new_label: string
  burned_label: string
  version: number
}

// Rows per multi-row INSERT; kept under SQLite's 32766 bound-parameter limit.
const BULK_INSERT_CHUNK = 500

const ITEM_COLUMNS =
  'dataset, type, level, characters, readings, meanings, audio, srs_state, srs_stage_id, available_at, created_at'

const ITEM_PLACEHOLDERS = '(?,?,?,?,?,?,?,?,?,?,?)'

/**
 * SQLite implementation of the Storage port.
 *
 * All methods are async to match the port, but better-sqlite3 itself is
 * synchronous, so each call resolves immediately.
 */
export class SqliteStorage implements Storage {
  private readonly db: DB
  // Only internal SQL is cached. The set is bounded by the fixed queries plus
  // the bulk-insert chunk sizes (at most BULK_INSERT_CHUNK variants).
  private readonly statements = new Map<string, Statement>()

  constructor(path: string) {
    this.db = new Database(path)
  }

  async init(): Promise<void> {
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS srs_stages (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        dataset  TEXT    NOT NULL,
        position INTEGER NOT NULL,
        name     TEXT    NOT NULL,
        interval INTEGER NOT NULL,
        color TEXT,
        UNIQUE (dataset, position)
      );

      CREATE TABLE IF NOT EXISTS dataset_srs (
        dataset              TEXT PRIMARY KEY,
        lapse_reset_stage_id INTEGER REFERENCES srs_stages(id) ON DELETE SET NULL,
        lapse_delay          INTEGER NOT NULL,
        new_label            TEXT    NOT NULL,
        burned_label         TEXT    NOT NULL,
        version              INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS items (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        type         TEXT    NOT NULL,
        dataset      TEXT,
        level        INTEGER NOT NULL DEFAULT 1,
        characters   TEXT    NOT NULL,
        readings     TEXT    NOT NULL,
        meanings     TEXT,
        audio        TEXT,
        srs_state    TEXT    NOT NULL DEFAULT 'new',
        srs_stage_id INTEGER REFERENCES srs_stages(id) ON DELETE SET NULL,
        available_at INTEGER,
        created_at   INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reviews (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id         INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        dataset         TEXT,
        question_type   TEXT    NOT NULL,
        input           TEXT,
        correct         INTEGER NOT NULL,
        srs_state_after TEXT    NOT NULL,
        srs_stage_id    INTEGER REFERENCES srs_stages(id) ON DELETE SET NULL,
        srs_stage_name  TEXT,
        answered_at     INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_srs_stages_dataset
        ON srs_stages (dataset, position);
      CREATE INDEX IF NOT EXISTS idx_items_dataset ON items (dataset);
      CREATE INDEX IF NOT EXISTS idx_items_dataset_state_available
        ON items (dataset, srs_state, available_at);
      CREATE INDEX IF NOT EXISTS idx_items_dataset_state_level
        ON items (dataset, srs_state, level, id);
      CREATE INDEX IF NOT EXISTS idx_items_dataset_state_stage_available
        ON items (dataset, srs_state, srs_stage_id, available_at);
      CREATE INDEX IF NOT EXISTS idx_reviews_item ON reviews (item_id);
      CREATE INDEX IF NOT EXISTS idx_reviews_dataset ON reviews (dataset);
    `)
  }

  async close(): Promise<void> {
    this.statements.clear()
    this.db.close()
  }

  async countItems(dataset: string): Promise<number> {
    const row = this.statement('SELECT COUNT(*) AS n FROM items WHERE dataset = ?').get(
      dataset
    ) as {
      n: number
    }
    return row.n
  }

  async listItems(dataset?: string, options?: ListOptions): Promise<StoredItem[]> {
    const { offset = 0, limit } = options ?? {}
    const afterId = normalizeAfterId(options?.afterId)

    if (afterId !== undefined) {
      return this.listItemsAfter(dataset, afterId, limit)
    }
    if (limit !== undefined || offset > 0) {
      return this.listItemsPage(dataset, limit, offset)
    }
    return this.listItemsAll(dataset)
  }

  async dueItems(dataset: string, now: number, limit: number): Promise<StoredItem[]> {
    const rows = this.statement(
      `
      SELECT * FROM items
      WHERE dataset = ?
        AND srs_state = 'learning'
        AND available_at IS NOT NULL
        AND available_at <= ?
      ORDER BY available_at ASC, id ASC
      LIMIT ?
    `
    ).all(dataset, now, normalizeLimit(limit)) as ItemRow[]
    return rows.map(toStoredItem)
  }

  async newItems(dataset: string, limit: number): Promise<StoredItem[]> {
    const rows = this.statement(
      `
      SELECT * FROM items
      WHERE dataset = ?
        AND srs_state = 'new'
      ORDER BY level ASC, id ASC
      LIMIT ?
    `
    ).all(dataset, normalizeLimit(limit)) as ItemRow[]
    return rows.map(toStoredItem)
  }

  async datasetStatistics(now: number): Promise<DatasetStatistics[]> {
    const rows = this.statement(
      `
      SELECT
        dataset,
        srs_state,
        srs_stage_id,
        count(*) AS total,
        sum(case when srs_state = 'learning'
                      AND available_at IS NOT NULL
                      AND available_at <= ? then 1 else 0 end) AS due
      FROM items
      WHERE dataset IS NOT NULL
      GROUP BY dataset, srs_state, srs_stage_id
    `
    ).all(now) as StageCountRow[]

    const byDataset = new Map<string, DatasetStatistics>()
    for (const row of rows) {
      let entry = byDataset.get(row.dataset)
      if (!entry) {
        entry = {
          dataset: row.dataset,
          total: 0,
          newCount: 0,
          burned: 0,
          due: 0,
          stageCounts: new Map(),
        }
        byDataset.set(row.dataset, entry)
      }

      const count = Number(row.total)
      entry.total += count
      if (row.srs_state === 'new') {
        entry.newCount += count
      } else if (row.srs_state === 'burned') {
        entry.burned += count
      } else if (row.srs_state === 'learning' && row.srs_stage_id !== null) {
        entry.stageCounts.set(
          row.srs_stage_id,
          (entry.stageCounts.get(row.srs_stage_id) ?? 0) + count
        )
        entry.due += Number(row.due)
      }
    }

    return [...byDataset.values()]
  }

  async getItem(id: number): Promise<StoredItem | undefined> {
    const row = this.statement('SELECT * FROM items WHERE id = ?').get(id) as ItemRow | undefined
    return row ? toStoredItem(row) : undefined
  }

  async insertItem(item: NewItem): Promise<number> {
    const info = this.statement(
      `INSERT INTO items (${ITEM_COLUMNS}) VALUES ${ITEM_PLACEHOLDERS}`
    ).run(...itemParams(item))
    return Number(info.lastInsertRowid)
  }

  async insertItems(items: NewItem[]): Promise<number> {
    if (items.length === 0) {
      return 0
    }
    const insert = this.db.transaction((rows: NewItem[]) => this.insertItemsSync(rows))
    return insert(items)
  }

  async replaceDataset(dataset: string, items: NewItem[]): Promise<number> {
    const replace = this.db.transaction(() => {
      this.deleteItemsAndReviewsSync(dataset)
      return this.insertItemsSync(items)
    })
    return replace()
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
    const remove = this.db.transaction((id: string) => this.deleteDatasetSync(id))
    remove(dataset)
  }

  async getSrsConfig(dataset: string): Promise<ResolvedSrsConfig | null> {
    return this.getSrsConfigSync(dataset)
  }

  async seedSrsConfig(dataset: string, seed: SrsSeedConfig): Promise<ResolvedSrsConfig> {
    const run = this.db.transaction(() => {
      const existing = this.getSrsConfigSync(dataset)
      if (existing) {
        return existing
      }

      const insertStage = this.statement(
        'INSERT INTO srs_stages (dataset, position, name, interval, color) VALUES (?, ?, ?, ?, ?)'
      )
      const stageIds: number[] = []
      for (const [position, stage] of seed.stages.entries()) {
        const info = insertStage.run(
          dataset,
          position,
          stage.name,
          stage.interval,
          stage.color ?? null
        )
        stageIds.push(Number(info.lastInsertRowid))
      }

      const resetId = stageIds[seed.lapseResetPosition] ?? stageIds[0] ?? null
      this.statement(
        `INSERT INTO dataset_srs
          (dataset, lapse_reset_stage_id, lapse_delay, new_label, burned_label, version)
         VALUES (?, ?, ?, ?, ?, 1)`
      ).run(dataset, resetId, seed.lapseDelay, seed.newLabel, seed.burnedLabel)

      return this.requireSrsConfigSync(dataset)
    })
    return run()
  }

  async createSrsStage(dataset: string, input: SrsStageInput): Promise<ResolvedSrsConfig> {
    const run = this.db.transaction(() => {
      const config = this.requireSrsConfigSync(dataset)
      const position = config.stages.length
      this.statement(
        'INSERT INTO srs_stages (dataset, position, name, interval, color) VALUES (?, ?, ?, ?, ?)'
      ).run(dataset, position, input.name, input.interval, input.color ?? null)
      this.bumpSrsVersion(dataset)

      return this.requireSrsConfigSync(dataset)
    })
    return run()
  }

  async updateSrsStage(
    dataset: string,
    stageId: number,
    patch: SrsStagePatch
  ): Promise<ResolvedSrsConfig> {
    const run = this.db.transaction(() => {
      const stage = this.getSrsStageSync(dataset, stageId)
      if (!stage) {
        throw new NotFoundError(`SRS stage ${stageId} not found in dataset '${dataset}'`)
      }

      this.statement(
        'UPDATE srs_stages SET name = ?, interval = ?, color = ? WHERE id = ? AND dataset = ?'
      ).run(
        patch.name ?? stage.name,
        patch.interval ?? stage.interval,
        patch.color !== undefined ? (patch.color ?? null) : stage.color,
        stageId,
        dataset
      )
      this.bumpSrsVersion(dataset)

      return this.requireSrsConfigSync(dataset)
    })
    return run()
  }

  async srsStageImpact(dataset: string, stageId: number, now: number): Promise<SrsStageImpact> {
    const row = this.statement(
      `
      SELECT
        count(*) AS learning,
        sum(case when available_at IS NOT NULL AND available_at <= ? then 1 else 0 end) AS due
      FROM items
      WHERE dataset = ?
        AND srs_state = 'learning'
        AND srs_stage_id = ?
    `
    ).get(now, dataset, stageId) as { learning: number; due: number }
    return {
      learning: Number(row.learning),
      due: Number(row.due ?? 0),
    }
  }

  async deleteSrsStage(
    dataset: string,
    stageId: number,
    removal: SrsStageRemoval
  ): Promise<ResolvedSrsConfig> {
    const run = this.db.transaction(() => {
      const config = this.requireSrsConfigSync(dataset)
      const stage = config.stages.find(candidate => candidate.id === stageId)
      if (!stage) {
        throw new NotFoundError(`SRS stage ${stageId} not found in dataset '${dataset}'`)
      }
      if (config.stages.length <= 1) {
        throw new Error('Cannot delete the last SRS stage')
      }
      const resetWasDeleted = config.lapse.resetTo === stageId

      if (removal.action === 'move') {
        const target = config.stages.find(candidate => candidate.id === removal.targetStageId)
        if (!target) {
          throw new NotFoundError(`Target SRS stage ${removal.targetStageId} not found`)
        }
        if (target.id === stageId) {
          throw new Error('Cannot move items to the stage being deleted')
        }
        this.statement(
          `UPDATE items SET srs_stage_id = ?
           WHERE dataset = ? AND srs_state = 'learning' AND srs_stage_id = ?`
        ).run(target.id, dataset, stageId)
      } else if (removal.action === 'burn') {
        this.statement(
          `UPDATE items
           SET srs_state = 'burned', srs_stage_id = NULL, available_at = NULL
           WHERE dataset = ? AND srs_state = 'learning' AND srs_stage_id = ?`
        ).run(dataset, stageId)
      } else {
        this.statement(
          `UPDATE items
           SET srs_state = 'new', srs_stage_id = NULL, available_at = NULL
           WHERE dataset = ? AND srs_state = 'learning' AND srs_stage_id = ?`
        ).run(dataset, stageId)
      }

      this.statement('DELETE FROM srs_stages WHERE id = ? AND dataset = ?').run(stageId, dataset)
      this.compactStagePositionsSync(dataset, stage.position)

      if (resetWasDeleted) {
        const reset = this.statement(
          'SELECT id FROM srs_stages WHERE dataset = ? ORDER BY position ASC LIMIT 1'
        ).get(dataset) as { id: number }
        this.statement('UPDATE dataset_srs SET lapse_reset_stage_id = ? WHERE dataset = ?').run(
          reset.id,
          dataset
        )
      }
      this.bumpSrsVersion(dataset)

      return this.requireSrsConfigSync(dataset)
    })
    return run()
  }

  async insertReview(review: NewReview): Promise<void> {
    this.statement(
      `
      INSERT INTO reviews
        (item_id, dataset, question_type, input, correct, srs_state_after, srs_stage_id, srs_stage_name, answered_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
    ).run(
      review.item_id,
      review.dataset,
      review.question_type,
      review.input,
      review.correct ? 1 : 0,
      review.srs_state_after,
      review.srs_stage_id,
      review.srs_stage_name,
      review.answered_at
    )
  }

  async listReviews(itemId?: number): Promise<ReviewRecord[]> {
    const rows = (
      itemId === undefined
        ? this.statement('SELECT * FROM reviews ORDER BY id ASC').all()
        : this.statement('SELECT * FROM reviews WHERE item_id = ? ORDER BY id ASC').all(itemId)
    ) as ReviewRow[]
    return rows.map(toReviewRecord)
  }

  async clear(): Promise<void> {
    const clear = this.db.transaction(() => {
      this.statement('DELETE FROM reviews').run()
      this.statement('DELETE FROM items').run()
      this.statement('DELETE FROM dataset_srs').run()
      this.statement('DELETE FROM srs_stages').run()
    })
    clear()
  }

  private statement(sql: string): Statement {
    const existing = this.statements.get(sql)
    if (existing) {
      return existing
    }
    const prepared = this.db.prepare(sql)
    this.statements.set(sql, prepared)
    return prepared
  }

  private insertItemsSync(items: NewItem[]): number {
    let inserted = 0
    for (let start = 0; start < items.length; start += BULK_INSERT_CHUNK) {
      const chunk = items.slice(start, start + BULK_INSERT_CHUNK)
      const placeholders = chunk.map(() => ITEM_PLACEHOLDERS).join(', ')
      const params = chunk.flatMap(itemParams)
      this.statement(`INSERT INTO items (${ITEM_COLUMNS}) VALUES ${placeholders}`).run(...params)
      inserted += chunk.length
    }
    return inserted
  }

  private listItemsAll(dataset?: string): StoredItem[] {
    return dataset
      ? this.queryItems('SELECT * FROM items WHERE dataset = ? ORDER BY id ASC', dataset)
      : this.queryItems('SELECT * FROM items ORDER BY id ASC')
  }

  private listItemsAfter(
    dataset: string | undefined,
    afterId: number,
    limit?: number
  ): StoredItem[] {
    const max = limit === undefined ? -1 : normalizeLimit(limit)
    return dataset
      ? this.queryItems(
          'SELECT * FROM items WHERE dataset = ? AND id > ? ORDER BY id ASC LIMIT ?',
          dataset,
          afterId,
          max
        )
      : this.queryItems('SELECT * FROM items WHERE id > ? ORDER BY id ASC LIMIT ?', afterId, max)
  }

  private listItemsPage(
    dataset: string | undefined,
    limit: number | undefined,
    offset: number
  ): StoredItem[] {
    const max = limit === undefined ? -1 : normalizeLimit(limit)
    const start = normalizeOffset(offset)
    return dataset
      ? this.queryItems(
          'SELECT * FROM items WHERE dataset = ? ORDER BY id ASC LIMIT ? OFFSET ?',
          dataset,
          max,
          start
        )
      : this.queryItems('SELECT * FROM items ORDER BY id ASC LIMIT ? OFFSET ?', max, start)
  }

  private queryItems(sql: string, ...params: unknown[]): StoredItem[] {
    return (this.statement(sql).all(...params) as ItemRow[]).map(toStoredItem)
  }

  private deleteItemsAndReviewsSync(dataset: string): void {
    // The item lookup also removes reviews written before dataset was stored.
    this.statement(
      `DELETE FROM reviews
       WHERE dataset = ?
          OR item_id IN (SELECT id FROM items WHERE dataset = ?)`
    ).run(dataset, dataset)
    this.statement('DELETE FROM items WHERE dataset = ?').run(dataset)
  }

  private deleteDatasetSync(dataset: string): void {
    this.deleteItemsAndReviewsSync(dataset)
    this.statement('DELETE FROM dataset_srs WHERE dataset = ?').run(dataset)
    this.statement('DELETE FROM srs_stages WHERE dataset = ?').run(dataset)
  }

  private getSrsConfigSync(dataset: string): ResolvedSrsConfig | null {
    const settings = this.statement('SELECT * FROM dataset_srs WHERE dataset = ?').get(dataset) as
      SrsSettingsRow | undefined
    if (!settings) {
      return null
    }

    const stages = (
      this.statement('SELECT * FROM srs_stages WHERE dataset = ? ORDER BY position ASC').all(
        dataset
      ) as SrsStageRow[]
    ).map(toSrsStage)

    return {
      dataset,
      stages,
      lapse: {
        resetTo: settings.lapse_reset_stage_id,
        delay: settings.lapse_delay,
      },
      labels: {
        new: settings.new_label,
        burned: settings.burned_label,
      },
      version: settings.version,
    }
  }

  private requireSrsConfigSync(dataset: string): ResolvedSrsConfig {
    const config = this.getSrsConfigSync(dataset)
    if (!config) {
      throw new Error(`SRS config not found for dataset '${dataset}'`)
    }
    return config
  }

  private getSrsStageSync(dataset: string, stageId: number): SrsStage | undefined {
    const row = this.statement('SELECT * FROM srs_stages WHERE id = ? AND dataset = ?').get(
      stageId,
      dataset
    ) as SrsStageRow | undefined
    return row ? toSrsStage(row) : undefined
  }

  /**
   * Close the gap left by a deleted stage. Positions are negated first so the
   * unique `(dataset, position)` constraint never collides mid-update.
   */
  private compactStagePositionsSync(dataset: string, deletedPosition: number): void {
    this.statement(
      'UPDATE srs_stages SET position = -position WHERE dataset = ? AND position > ?'
    ).run(dataset, deletedPosition)
    this.statement(
      'UPDATE srs_stages SET position = -position - 1 WHERE dataset = ? AND position < 0'
    ).run(dataset)
  }

  private bumpSrsVersion(dataset: string): void {
    this.statement('UPDATE dataset_srs SET version = version + 1 WHERE dataset = ?').run(dataset)
  }

  private applyUpdate(id: number, patch: ItemPatch): void {
    const fields: string[] = []
    const params: unknown[] = []

    if (patch.srs_state !== undefined) {
      fields.push('srs_state = ?')
      params.push(patch.srs_state)
    }
    if (patch.srs_stage_id !== undefined) {
      fields.push('srs_stage_id = ?')
      params.push(patch.srs_stage_id)
    }
    if (patch.available_at !== undefined) {
      fields.push('available_at = ?')
      params.push(patch.available_at)
    }
    if (fields.length === 0) {
      return
    }

    this.statement(`UPDATE items SET ${fields.join(', ')} WHERE id = ?`).run(...params, id)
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
    item.srs_state ?? 'new',
    item.srs_stage_id ?? null,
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
    srs_state: row.srs_state as SrsState,
    srs_stage_id: row.srs_stage_id,
    available_at: row.available_at,
    created_at: row.created_at,
  }
}

function toReviewRecord(row: ReviewRow): ReviewRecord {
  return {
    id: row.id,
    item_id: row.item_id,
    dataset: row.dataset,
    question_type: row.question_type as QuestionType,
    input: row.input ?? '',
    correct: row.correct !== 0,
    srs_state_after: row.srs_state_after as SrsState,
    srs_stage_id: row.srs_stage_id,
    srs_stage_name: row.srs_stage_name,
    answered_at: row.answered_at,
  }
}

function toSrsStage(row: SrsStageRow): SrsStage {
  return {
    id: row.id,
    position: row.position,
    name: row.name,
    interval: row.interval,
    color: (row.color as SrsStage['color']) ?? undefined,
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
