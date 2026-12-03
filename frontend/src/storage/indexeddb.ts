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
} from '@shared/storage/types'
import type {
  QuestionType,
  ResolvedSrsConfig,
  SrsSeedConfig,
  SrsStage,
  SrsStageImpact,
  SrsStageInput,
  SrsStagePatch,
  SrsStageRemoval,
} from '@shared/types'

const DB_VERSION = 1
const ITEMS = 'items'
const REVIEWS = 'reviews'
const SRS_STAGES = 'srs_stages'
const DATASET_SRS = 'dataset_srs'

const DATASET_INDEX = 'dataset'
const DATASET_ID_INDEX = 'dataset_id'
const DATASET_STATE_AVAILABLE_INDEX = 'dataset_state_available'
const DATASET_STATE_LEVEL_INDEX = 'dataset_state_level'
const DATASET_STAGE_LEVEL_INDEX = 'dataset_stage_level'
const DATASET_STAGE_INDEX = 'dataset_stage'
const DATASET_POSITION_INDEX = 'dataset_position'
const REVIEW_ITEM_INDEX = 'item_id'

/** Item reads issued per batch during bulk updates. */
const UPDATE_READ_BATCH = 200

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

/** Resolve a single IndexedDB request. */
function requestDone<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

/** Collect up to `limit` matching cursor values, skipping `offset` matches. */
function collectCursor<T>(
  request: IDBRequest<IDBCursorWithValue | null>,
  limit: number,
  accept: (value: T) => boolean = () => true,
  offset = 0
): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const values: T[] = []
    let skipped = 0
    request.onerror = () => reject(request.error ?? new Error('IndexedDB cursor failed'))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve(values)
        return
      }

      const value = cursor.value as T
      if (accept(value)) {
        if (skipped < offset) {
          skipped += 1
        } else {
          values.push(value)
        }
      }
      if (values.length >= limit) {
        resolve(values)
        return
      }
      cursor.continue()
    }
  })
}

/** Visit every key from an index cursor without cloning full records. */
function forEachCursorKey(
  request: IDBRequest<IDBCursor | null>,
  visit: (key: IDBValidKey) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error ?? new Error('IndexedDB cursor failed'))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve()
        return
      }
      try {
        visit(cursor.key)
      } catch (error) {
        reject(error)
        return
      }
      cursor.continue()
    }
  })
}

/** Apply a mutation to every value reached by a cursor. */
function mutateCursor<T>(
  request: IDBRequest<IDBCursorWithValue | null>,
  mutate: (value: T) => T | null
): Promise<void> {
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error ?? new Error('IndexedDB cursor failed'))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve()
        return
      }
      const next = mutate(cursor.value as T)
      if (next) {
        cursor.update(next)
      }
      cursor.continue()
    }
  })
}

/** Resolve when a transaction commits, or reject when it aborts/fails. */
function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction failed'))
  })
}

/** Abort a transaction without masking the original error. */
function abort(transaction: IDBTransaction): void {
  try {
    transaction.abort()
  } catch {
    // The transaction may already be aborted or complete.
  }
}

/** Build the record inserted for a new item (no id; autoIncrement assigns one). */
function newItemRow(item: NewItem): Omit<StoredItem, 'id'> {
  return {
    dataset: item.dataset ?? null,
    type: item.type,
    level: item.level || 1,
    characters: item.characters,
    readings: Array.isArray(item.readings) ? [...item.readings] : [],
    meanings: Array.isArray(item.meanings) ? [...item.meanings] : [],
    audio: item.audio ?? null,
    srs_state: item.srs_state ?? 'new',
    srs_stage_id: item.srs_stage_id ?? null,
    available_at: item.available_at ?? null,
    created_at: item.created_at,
  }
}

/** Apply only the fields present in an item patch. */
function applyPatch(item: StoredItem, patch: ItemPatch): StoredItem {
  const next = { ...item }
  if (patch.srs_state !== undefined) {
    next.srs_state = patch.srs_state
  }
  if (patch.srs_stage_id !== undefined) {
    next.srs_stage_id = patch.srs_stage_id
  }
  if (patch.available_at !== undefined) {
    next.available_at = patch.available_at
  }
  return next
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

function buildSrsConfig(settings: SrsSettingsRow, stages: SrsStageRow[]): ResolvedSrsConfig {
  return {
    dataset: settings.dataset,
    stages: stages.map(toSrsStage),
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

/** IndexedDB Storage adapter for web mode; values stay structured-cloned. */
export class IndexedDbStorage implements Storage {
  private db: IDBDatabase | null = null
  private opening: Promise<void> | null = null

  constructor(private readonly name = 'simple-srs') {}

  async init(): Promise<void> {
    if (this.db) {
      return
    }
    // Reset a failed open so later calls can retry.
    this.opening ??= this.open().catch(error => {
      this.opening = null
      throw error
    })
    await this.opening
  }

  async close(): Promise<void> {
    if (this.opening) {
      await this.opening.catch(() => undefined)
    }
    this.db?.close()
    this.db = null
    this.opening = null
  }

  async countItems(dataset: string): Promise<number> {
    return this.withTransaction('readonly', ITEMS, transaction =>
      requestDone(transaction.objectStore(ITEMS).index(DATASET_INDEX).count(dataset))
    )
  }

  async listItems(dataset?: string, options?: ListOptions): Promise<StoredItem[]> {
    const offset = normalizeOffset(options?.offset)
    const limit = options?.limit === undefined ? undefined : normalizeLimit(options.limit)
    if (limit === 0) {
      return []
    }

    const afterId = normalizeAfterId(options?.afterId)
    if (afterId !== undefined) {
      return this.withTransaction('readonly', ITEMS, transaction => {
        const store = transaction.objectStore(ITEMS)
        if (dataset === undefined) {
          return collectCursor<StoredItem>(
            store.openCursor(IDBKeyRange.lowerBound(afterId, true)),
            limit ?? Number.POSITIVE_INFINITY
          )
        }
        return collectCursor<StoredItem>(
          store
            .index(DATASET_ID_INDEX)
            .openCursor(
              IDBKeyRange.bound([dataset, afterId], [dataset, Number.POSITIVE_INFINITY], true)
            ),
          limit ?? Number.POSITIVE_INFINITY
        )
      })
    }

    if (offset === 0 && limit === undefined) {
      const rows = await this.withTransaction('readonly', ITEMS, transaction => {
        const store = transaction.objectStore(ITEMS)
        return requestDone(
          dataset === undefined ? store.getAll() : store.index(DATASET_INDEX).getAll(dataset)
        )
      })
      // getAll returns primary-key order (id); no sort needed.
      return rows as StoredItem[]
    }

    return this.withTransaction('readonly', ITEMS, transaction => {
      const store = transaction.objectStore(ITEMS)
      const source = dataset === undefined ? store : store.index(DATASET_INDEX)
      return collectCursor<StoredItem>(
        source.openCursor(),
        limit ?? Number.POSITIVE_INFINITY,
        () => true,
        offset
      )
    })
  }

  async dueItems(dataset: string, now: number, limit: number): Promise<StoredItem[]> {
    const max = normalizeLimit(limit)
    if (max === 0) {
      return []
    }

    // [dataset, state, available_at] order lets the cursor stop at `limit`.
    return this.withTransaction('readonly', ITEMS, transaction =>
      collectCursor<StoredItem>(
        transaction
          .objectStore(ITEMS)
          .index(DATASET_STATE_AVAILABLE_INDEX)
          .openCursor(
            IDBKeyRange.bound(
              [dataset, 'learning', Number.NEGATIVE_INFINITY],
              [dataset, 'learning', now]
            )
          ),
        max
      )
    )
  }

  async newItems(dataset: string, limit: number): Promise<StoredItem[]> {
    const max = normalizeLimit(limit)
    if (max === 0) {
      return []
    }

    // [dataset, state, level] is already sorted by level then id.
    return this.withTransaction('readonly', ITEMS, transaction =>
      collectCursor<StoredItem>(
        transaction
          .objectStore(ITEMS)
          .index(DATASET_STATE_LEVEL_INDEX)
          .openCursor(
            IDBKeyRange.bound(
              [dataset, 'new', Number.NEGATIVE_INFINITY],
              [dataset, 'new', Number.POSITIVE_INFINITY]
            )
          ),
        max
      )
    )
  }

  async datasetStatistics(now: number): Promise<DatasetStatistics[]> {
    const byDataset = new Map<string, DatasetStatistics>()
    const entry = (dataset: string): DatasetStatistics => {
      let found = byDataset.get(dataset)
      if (!found) {
        found = {
          dataset,
          total: 0,
          newCount: 0,
          burned: 0,
          due: 0,
          stageCounts: new Map(),
        }
        byDataset.set(dataset, found)
      }
      return found
    }

    // Key-only scan: totals, new, and burned without cloning every item.
    await this.withTransaction('readonly', ITEMS, transaction =>
      forEachCursorKey(
        transaction.objectStore(ITEMS).index(DATASET_STATE_LEVEL_INDEX).openKeyCursor(),
        key => {
          if (!Array.isArray(key)) {
            return
          }
          const [dataset, state] = key
          if (typeof dataset !== 'string' || typeof state !== 'string') {
            return
          }
          const row = entry(dataset)
          row.total += 1
          if (state === 'new') {
            row.newCount += 1
          } else if (state === 'burned') {
            row.burned += 1
          }
        }
      )
    )

    // Learning items always have a non-null stage id, so this index is enough
    // to group them by stage.
    await this.withTransaction('readonly', ITEMS, transaction =>
      forEachCursorKey(
        transaction.objectStore(ITEMS).index(DATASET_STAGE_LEVEL_INDEX).openKeyCursor(),
        key => {
          if (!Array.isArray(key)) {
            return
          }
          const [dataset, stageId] = key
          if (typeof dataset !== 'string' || typeof stageId !== 'number') {
            return
          }
          const row = entry(dataset)
          row.stageCounts.set(stageId, (row.stageCounts.get(stageId) ?? 0) + 1)
        }
      )
    )

    const entries = [...byDataset.values()]
    if (entries.length === 0) {
      return []
    }

    // Due count is time-dependent, so query the state/available index per dataset.
    await this.withTransaction('readonly', ITEMS, async transaction => {
      const dueIndex = transaction.objectStore(ITEMS).index(DATASET_STATE_AVAILABLE_INDEX)
      const dueCounts = entries.map(row =>
        requestDone(
          dueIndex.count(
            IDBKeyRange.bound(
              [row.dataset, 'learning', Number.NEGATIVE_INFINITY],
              [row.dataset, 'learning', now]
            )
          )
        )
      )
      const counts = await Promise.all(dueCounts)
      entries.forEach((row, index) => {
        row.due = counts[index]
      })
    })

    return entries
  }

  async getItem(id: number): Promise<StoredItem | undefined> {
    const row = await this.withTransaction('readonly', ITEMS, transaction =>
      requestDone(transaction.objectStore(ITEMS).get(id))
    )
    return row as StoredItem | undefined
  }

  async insertItem(item: NewItem): Promise<number> {
    return this.withTransaction('readwrite', ITEMS, async transaction => {
      const key = await requestDone(transaction.objectStore(ITEMS).add(newItemRow(item)))
      return Number(key)
    })
  }

  async insertItems(items: NewItem[]): Promise<number> {
    if (items.length === 0) {
      return 0
    }

    return this.withTransaction('readwrite', ITEMS, transaction => {
      const store = transaction.objectStore(ITEMS)
      for (const item of items) {
        store.add(newItemRow(item))
      }
      return items.length
    })
  }

  async replaceDataset(dataset: string, items: NewItem[]): Promise<number> {
    return this.withTransaction('readwrite', [ITEMS, REVIEWS], async transaction => {
      await this.deleteItemsAndReviewsInTransaction(transaction, dataset)
      const store = transaction.objectStore(ITEMS)
      for (const item of items) {
        store.add(newItemRow(item))
      }
      return items.length
    })
  }

  async updateItem(id: number, patch: ItemPatch): Promise<void> {
    await this.withTransaction('readwrite', ITEMS, async transaction => {
      const store = transaction.objectStore(ITEMS)
      const item = (await requestDone(store.get(id))) as StoredItem | undefined
      if (item) {
        store.put(applyPatch(item, patch))
      }
    })
  }

  async updateItems(updates: ItemUpdate[]): Promise<void> {
    if (updates.length === 0) {
      return
    }

    // Merge duplicate ids first so each item is read and written once.
    const patches = new Map<number, ItemPatch>()
    for (const { id, patch } of updates) {
      const merged = patches.get(id) ?? {}
      if (patch.srs_state !== undefined) {
        merged.srs_state = patch.srs_state
      }
      if (patch.srs_stage_id !== undefined) {
        merged.srs_stage_id = patch.srs_stage_id
      }
      if (patch.available_at !== undefined) {
        merged.available_at = patch.available_at
      }
      if (
        merged.srs_state !== undefined ||
        merged.srs_stage_id !== undefined ||
        merged.available_at !== undefined
      ) {
        patches.set(id, merged)
      }
    }

    const entries = [...patches.entries()]
    if (entries.length === 0) {
      return
    }

    await this.withTransaction('readwrite', ITEMS, async transaction => {
      const store = transaction.objectStore(ITEMS)
      for (let start = 0; start < entries.length; start += UPDATE_READ_BATCH) {
        const batch = entries.slice(start, start + UPDATE_READ_BATCH)
        const rows = (await Promise.all(batch.map(([id]) => requestDone(store.get(id))))) as (
          StoredItem | undefined
        )[]

        for (let index = 0; index < batch.length; index++) {
          const item = rows[index]
          if (!item) {
            continue
          }
          const next = applyPatch(item, batch[index][1])
          if (
            next.srs_state !== item.srs_state ||
            next.srs_stage_id !== item.srs_stage_id ||
            next.available_at !== item.available_at
          ) {
            store.put(next)
          }
        }
      }
    })
  }

  async deleteDataset(dataset: string): Promise<void> {
    await this.withTransaction(
      'readwrite',
      [ITEMS, REVIEWS, SRS_STAGES, DATASET_SRS],
      async transaction => {
        await this.deleteItemsAndReviewsInTransaction(transaction, dataset)
        await this.deleteSrsConfigInTransaction(transaction, dataset)
      }
    )
  }

  async getSrsConfig(dataset: string): Promise<ResolvedSrsConfig | null> {
    return this.withTransaction('readonly', [SRS_STAGES, DATASET_SRS], transaction =>
      this.getSrsConfigInTransaction(transaction, dataset)
    )
  }

  async seedSrsConfig(dataset: string, seed: SrsSeedConfig): Promise<ResolvedSrsConfig> {
    return this.withTransaction('readwrite', [SRS_STAGES, DATASET_SRS], async transaction => {
      const existing = await this.getSrsConfigInTransaction(transaction, dataset)
      if (existing) {
        return existing
      }

      const stages = transaction.objectStore(SRS_STAGES)
      const ids: number[] = []
      for (const [position, stage] of seed.stages.entries()) {
        const id = await requestDone(
          stages.add({
            dataset,
            position,
            name: stage.name,
            interval: stage.interval,
            color: stage.color ?? null,
          })
        )
        ids.push(Number(id))
      }

      const settings: SrsSettingsRow = {
        dataset,
        lapse_reset_stage_id: ids[seed.lapseResetPosition] ?? ids[0] ?? null,
        lapse_delay: seed.lapseDelay,
        new_label: seed.newLabel,
        burned_label: seed.burnedLabel,
        version: 1,
      }
      transaction.objectStore(DATASET_SRS).put(settings)
      return buildSrsConfig(settings, await this.getStageRows(transaction, dataset))
    })
  }

  async createSrsStage(dataset: string, input: SrsStageInput): Promise<ResolvedSrsConfig> {
    return this.withTransaction('readwrite', [SRS_STAGES, DATASET_SRS], async transaction => {
      const settings = await this.requireSettings(transaction, dataset)
      const stages = await this.getStageRows(transaction, dataset)
      const position = stages.length
      await requestDone(
        transaction.objectStore(SRS_STAGES).add({
          dataset,
          position,
          name: input.name,
          interval: input.interval,
          color: input.color ?? null,
        })
      )
      settings.version += 1
      transaction.objectStore(DATASET_SRS).put(settings)
      return buildSrsConfig(settings, await this.getStageRows(transaction, dataset))
    })
  }

  async updateSrsStage(
    dataset: string,
    stageId: number,
    patch: SrsStagePatch
  ): Promise<ResolvedSrsConfig> {
    return this.withTransaction('readwrite', [SRS_STAGES, DATASET_SRS], async transaction => {
      const settings = await this.requireSettings(transaction, dataset)
      const stages = transaction.objectStore(SRS_STAGES)
      const row = (await requestDone(stages.get(stageId))) as SrsStageRow | undefined
      if (!row || row.dataset !== dataset) {
        throw new NotFoundError(`SRS stage ${stageId} not found in dataset '${dataset}'`)
      }

      stages.put({
        ...row,
        name: patch.name ?? row.name,
        interval: patch.interval ?? row.interval,
        color: patch.color !== undefined ? (patch.color ?? null) : row.color,
      })
      settings.version += 1
      transaction.objectStore(DATASET_SRS).put(settings)
      return buildSrsConfig(settings, await this.getStageRows(transaction, dataset))
    })
  }

  async srsStageImpact(dataset: string, stageId: number, now: number): Promise<SrsStageImpact> {
    const items = await this.withTransaction('readonly', ITEMS, transaction =>
      requestDone(
        transaction
          .objectStore(ITEMS)
          .index(DATASET_STAGE_INDEX)
          .getAll(IDBKeyRange.bound([dataset, stageId], [dataset, stageId]))
      )
    )
    const learning = (items as StoredItem[]).filter(item => item.srs_state === 'learning')
    return {
      learning: learning.length,
      due: learning.filter(item => item.available_at !== null && item.available_at <= now).length,
    }
  }

  async deleteSrsStage(
    dataset: string,
    stageId: number,
    removal: SrsStageRemoval
  ): Promise<ResolvedSrsConfig> {
    return this.withTransaction(
      'readwrite',
      [ITEMS, REVIEWS, SRS_STAGES, DATASET_SRS],
      async transaction => {
        const settings = await this.requireSettings(transaction, dataset)
        const stages = await this.getStageRows(transaction, dataset)
        const stage = stages.find(candidate => candidate.id === stageId)
        if (!stage) {
          throw new NotFoundError(`SRS stage ${stageId} not found in dataset '${dataset}'`)
        }
        if (stages.length <= 1) {
          throw new Error('Cannot delete the last SRS stage')
        }

        if (removal.action === 'move') {
          const target = stages.find(candidate => candidate.id === removal.targetStageId)
          if (!target) {
            throw new NotFoundError(`Target SRS stage ${removal.targetStageId} not found`)
          }
          if (target.id === stageId) {
            throw new Error('Cannot move items to the stage being deleted')
          }
        }

        await this.applyStageRemoval(transaction, dataset, stageId, removal)

        // Keep review history, but detach rows that pointed at the deleted stage.
        const reviews = transaction.objectStore(REVIEWS)
        const reviewRows = (await requestDone(
          reviews.index(DATASET_INDEX).getAll(dataset)
        )) as ReviewRecord[]
        for (const review of reviewRows) {
          if (review.srs_stage_id === stageId) {
            reviews.put({ ...review, srs_stage_id: null })
          }
        }

        const stageStore = transaction.objectStore(SRS_STAGES)
        stageStore.delete(stageId)

        // Deleted position is now free, so shift later stages up in ascending order.
        const remaining = stages
          .filter(candidate => candidate.id !== stageId)
          .sort((a, b) => a.position - b.position)
        for (const row of remaining) {
          if (row.position > stage.position) {
            stageStore.put({ ...row, position: row.position - 1 })
          }
        }

        if (settings.lapse_reset_stage_id === stageId) {
          settings.lapse_reset_stage_id = remaining[0]?.id ?? null
        }
        settings.version += 1
        transaction.objectStore(DATASET_SRS).put(settings)

        return buildSrsConfig(settings, await this.getStageRows(transaction, dataset))
      }
    )
  }

  async insertReview(review: NewReview): Promise<void> {
    await this.withTransaction('readwrite', REVIEWS, transaction => {
      transaction.objectStore(REVIEWS).add({
        item_id: review.item_id,
        dataset: review.dataset,
        question_type: review.question_type,
        input: review.input,
        correct: review.correct,
        srs_state_after: review.srs_state_after,
        srs_stage_id: review.srs_stage_id,
        srs_stage_name: review.srs_stage_name,
        answered_at: review.answered_at,
      })
    })
  }

  async listReviews(itemId?: number): Promise<ReviewRecord[]> {
    const rows = await this.withTransaction('readonly', REVIEWS, transaction => {
      const store = transaction.objectStore(REVIEWS)
      return requestDone(
        itemId === undefined ? store.getAll() : store.index(REVIEW_ITEM_INDEX).getAll(itemId)
      )
    })
    // getAll is already in primary-key order.
    return (rows as ReviewRecord[]).map(row => ({
      ...row,
      dataset: row.dataset ?? null,
      question_type: row.question_type as QuestionType,
      input: row.input ?? '',
      correct: Boolean(row.correct),
    }))
  }

  async clear(): Promise<void> {
    await this.withTransaction(
      'readwrite',
      [ITEMS, REVIEWS, SRS_STAGES, DATASET_SRS],
      transaction => {
        transaction.objectStore(REVIEWS).clear()
        transaction.objectStore(ITEMS).clear()
        transaction.objectStore(SRS_STAGES).clear()
        transaction.objectStore(DATASET_SRS).clear()
      }
    )
  }

  /** Run `work` inside one transaction, rolling back when it fails. */
  private async withTransaction<T>(
    mode: IDBTransactionMode,
    storeNames: string | string[],
    work: (transaction: IDBTransaction) => T | Promise<T>
  ): Promise<T> {
    const transaction = this.requireDb().transaction(storeNames, mode)
    const finished = transactionDone(transaction)
    try {
      const result = await work(transaction)
      await finished
      return result
    } catch (error) {
      abort(transaction)
      await finished.catch(() => undefined)
      throw error
    }
  }

  private open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.name, DB_VERSION)

      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(ITEMS)) {
          const items = db.createObjectStore(ITEMS, { keyPath: 'id', autoIncrement: true })
          items.createIndex(DATASET_INDEX, 'dataset')
          items.createIndex(DATASET_ID_INDEX, ['dataset', 'id'])
          items.createIndex(DATASET_STATE_AVAILABLE_INDEX, ['dataset', 'srs_state', 'available_at'])
          items.createIndex(DATASET_STATE_LEVEL_INDEX, ['dataset', 'srs_state', 'level'])
          items.createIndex(DATASET_STAGE_LEVEL_INDEX, ['dataset', 'srs_stage_id', 'level'])
          items.createIndex(DATASET_STAGE_INDEX, ['dataset', 'srs_stage_id'])
        }
        if (!db.objectStoreNames.contains(REVIEWS)) {
          const reviews = db.createObjectStore(REVIEWS, {
            keyPath: 'id',
            autoIncrement: true,
          })
          reviews.createIndex(REVIEW_ITEM_INDEX, 'item_id')
          reviews.createIndex(DATASET_INDEX, 'dataset')
        }
        if (!db.objectStoreNames.contains(SRS_STAGES)) {
          const stages = db.createObjectStore(SRS_STAGES, {
            keyPath: 'id',
            autoIncrement: true,
          })
          stages.createIndex(DATASET_INDEX, 'dataset')
          stages.createIndex(DATASET_POSITION_INDEX, ['dataset', 'position'], {
            unique: true,
          })
        }
        if (!db.objectStoreNames.contains(DATASET_SRS)) {
          db.createObjectStore(DATASET_SRS, { keyPath: 'dataset' })
        }
      }

      request.onsuccess = () => {
        this.db = request.result
        this.db.onversionchange = () => {
          this.db?.close()
          this.db = null
          this.opening = null
        }
        resolve()
      }
      request.onerror = () => reject(request.error ?? new Error('Could not open IndexedDB'))
      request.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another tab'))
    })
  }

  private async getSrsConfigInTransaction(
    transaction: IDBTransaction,
    dataset: string
  ): Promise<ResolvedSrsConfig | null> {
    const settings = (await requestDone(transaction.objectStore(DATASET_SRS).get(dataset))) as
      SrsSettingsRow | undefined
    if (!settings) {
      return null
    }
    return buildSrsConfig(settings, await this.getStageRows(transaction, dataset))
  }

  private async requireSettings(
    transaction: IDBTransaction,
    dataset: string
  ): Promise<SrsSettingsRow> {
    const settings = (await requestDone(transaction.objectStore(DATASET_SRS).get(dataset))) as
      SrsSettingsRow | undefined
    if (!settings) {
      throw new Error(`SRS config not found for dataset '${dataset}'`)
    }
    return settings
  }

  private async getStageRows(transaction: IDBTransaction, dataset: string): Promise<SrsStageRow[]> {
    const rows = (await requestDone(
      transaction.objectStore(SRS_STAGES).index(DATASET_INDEX).getAll(dataset)
    )) as SrsStageRow[]
    return rows.sort((a, b) => a.position - b.position)
  }

  private async applyStageRemoval(
    transaction: IDBTransaction,
    dataset: string,
    stageId: number,
    removal: SrsStageRemoval
  ): Promise<void> {
    await mutateCursor<StoredItem>(
      transaction
        .objectStore(ITEMS)
        .index(DATASET_STAGE_INDEX)
        .openCursor(IDBKeyRange.bound([dataset, stageId], [dataset, stageId])),
      item => {
        if (item.srs_state !== 'learning') {
          return null
        }
        if (removal.action === 'move') {
          return { ...item, srs_stage_id: removal.targetStageId }
        }
        if (removal.action === 'burn') {
          return { ...item, srs_state: 'burned', srs_stage_id: null, available_at: null }
        }
        return { ...item, srs_state: 'new', srs_stage_id: null, available_at: null }
      }
    )
  }

  /** Delete every item in a dataset and its reviews inside one transaction. */
  private async deleteItemsAndReviewsInTransaction(
    transaction: IDBTransaction,
    dataset: string
  ): Promise<void> {
    const items = transaction.objectStore(ITEMS)
    const reviews = transaction.objectStore(REVIEWS)
    const reviewKeys = await requestDone(reviews.index(DATASET_INDEX).getAllKeys(dataset))
    for (const reviewKey of reviewKeys) {
      reviews.delete(reviewKey)
    }
    const itemKeys = await requestDone(items.index(DATASET_INDEX).getAllKeys(dataset))
    for (const itemKey of itemKeys) {
      items.delete(itemKey)
    }
  }

  /** Delete a dataset's persisted SRS config inside one transaction. */
  private async deleteSrsConfigInTransaction(
    transaction: IDBTransaction,
    dataset: string
  ): Promise<void> {
    const stages = transaction.objectStore(SRS_STAGES)
    const stageKeys = await requestDone(stages.index(DATASET_INDEX).getAllKeys(dataset))
    for (const key of stageKeys) {
      stages.delete(key)
    }
    transaction.objectStore(DATASET_SRS).delete(dataset)
  }

  private requireDb(): IDBDatabase {
    if (!this.db) {
      throw new Error('IndexedDbStorage.init() must be called before using storage')
    }
    return this.db
  }
}
