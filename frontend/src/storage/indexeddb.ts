import {
  burnedStageLimit,
  normalizeAfterId,
  normalizeLimit,
  normalizeOffset,
} from '@shared/storage'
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
import type { QuestionType } from '@shared/types'

const DB_VERSION = 1
const ITEMS = 'items'
const REVIEWS = 'reviews'

const DATASET_INDEX = 'dataset'
const DATASET_ID_INDEX = 'dataset_id'
const DATASET_AVAILABLE_INDEX = 'dataset_available_at'
const DATASET_STAGE_AVAILABLE_INDEX = 'dataset_srs_stage_available_at'
const DATASET_STAGE_LEVEL_INDEX = 'dataset_srs_stage_level'
const REVIEW_ITEM_INDEX = 'item_id'

/** Item reads issued per batch during bulk updates. */
const UPDATE_READ_BATCH = 200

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
    srs_stage: item.srs_stage ?? -1,
    available_at: item.available_at ?? null,
    created_at: item.created_at,
  }
}

/** Apply only the fields present in an item patch. */
function applyPatch(item: StoredItem, patch: ItemPatch): StoredItem {
  const next = { ...item }
  if (patch.srs_stage !== undefined) {
    next.srs_stage = patch.srs_stage
  }
  if (patch.available_at !== undefined) {
    next.available_at = patch.available_at
  }
  return next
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

  async dueItems(
    dataset: string,
    now: number,
    burnedStage: number,
    limit: number
  ): Promise<StoredItem[]> {
    const stageLimit = burnedStageLimit(burnedStage)
    const max = normalizeLimit(limit)
    if (max === 0) {
      return []
    }

    // [dataset, available_at] order lets the cursor stop at `limit`.
    return this.withTransaction('readonly', ITEMS, transaction =>
      collectCursor<StoredItem>(
        transaction
          .objectStore(ITEMS)
          .index(DATASET_AVAILABLE_INDEX)
          .openCursor(IDBKeyRange.bound([dataset, Number.NEGATIVE_INFINITY], [dataset, now])),
        max,
        item => item.srs_stage >= 0 && item.srs_stage < stageLimit
      )
    )
  }

  async newItems(dataset: string, limit: number): Promise<StoredItem[]> {
    const max = normalizeLimit(limit)
    if (max === 0) {
      return []
    }

    // [dataset, srs_stage, level] is already sorted by level then id.
    return this.withTransaction('readonly', ITEMS, transaction =>
      collectCursor<StoredItem>(
        transaction
          .objectStore(ITEMS)
          .index(DATASET_STAGE_LEVEL_INDEX)
          .openCursor(
            IDBKeyRange.bound(
              [dataset, -1, Number.NEGATIVE_INFINITY],
              [dataset, -1, Number.POSITIVE_INFINITY]
            )
          ),
        max
      )
    )
  }

  async datasetStatistics(
    now: number,
    burnedStages: ReadonlyMap<string, number>
  ): Promise<DatasetStatistics[]> {
    const byDataset = new Map<string, DatasetStatistics>()

    // Key-only scan: aggregate stage counts without cloning every item.
    await this.withTransaction('readonly', ITEMS, transaction =>
      forEachCursorKey(
        transaction.objectStore(ITEMS).index(DATASET_STAGE_LEVEL_INDEX).openKeyCursor(),
        key => {
          if (!Array.isArray(key)) {
            return
          }
          const [dataset, stage] = key
          if (typeof dataset !== 'string' || typeof stage !== 'number') {
            return
          }

          // Skip orphaned items whose dataset is no longer registered.
          const stageLimit = burnedStages.get(dataset)
          if (stageLimit === undefined) {
            return
          }

          let entry = byDataset.get(dataset)
          if (!entry) {
            entry = {
              dataset,
              total: 0,
              newCount: 0,
              burned: 0,
              due: 0,
              stageCounts: Array.from({ length: stageLimit }, () => 0),
            }
            byDataset.set(dataset, entry)
          }

          entry.total += 1
          if (stage === -1) {
            entry.newCount += 1
          } else if (stage === stageLimit) {
            entry.burned += 1
          } else if (stage >= 0 && stage < stageLimit) {
            entry.stageCounts[stage] += 1
          }
        }
      )
    )

    const entries = [...byDataset.values()]
    if (entries.length === 0) {
      return []
    }

    // Due count is time-dependent, so count each reviewable stage (0..burned-1)
    // with an available_at at or before now. Counting per stage keeps future
    // reviews and out-of-range stages (e.g. stale data after a ladder change)
    // out of the total.
    await this.withTransaction('readonly', ITEMS, async transaction => {
      const dueIndex = transaction.objectStore(ITEMS).index(DATASET_STAGE_AVAILABLE_INDEX)
      const dueCounts = entries.map(entry => {
        const stageLimit = burnedStages.get(entry.dataset)
        if (stageLimit === undefined) {
          return Promise.resolve(0)
        }
        // Issue every count before awaiting so the transaction stays active.
        const requests = Array.from({ length: stageLimit }, (_, stage) =>
          requestDone(
            dueIndex.count(
              IDBKeyRange.bound(
                [entry.dataset, stage, Number.NEGATIVE_INFINITY],
                [entry.dataset, stage, now]
              )
            )
          )
        )
        return Promise.all(requests).then(counts => counts.reduce((sum, count) => sum + count, 0))
      })
      const counts = await Promise.all(dueCounts)
      entries.forEach((entry, index) => {
        entry.due = counts[index]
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
      await this.deleteDatasetInTransaction(transaction, dataset)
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
      if (patch.srs_stage !== undefined) {
        merged.srs_stage = patch.srs_stage
      }
      if (patch.available_at !== undefined) {
        merged.available_at = patch.available_at
      }
      if (merged.srs_stage !== undefined || merged.available_at !== undefined) {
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
          if (next.srs_stage !== item.srs_stage || next.available_at !== item.available_at) {
            store.put(next)
          }
        }
      }
    })
  }

  async deleteDataset(dataset: string): Promise<void> {
    await this.withTransaction('readwrite', [ITEMS, REVIEWS], transaction =>
      this.deleteDatasetInTransaction(transaction, dataset)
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
        srs_stage_after: review.srs_stage_after,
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
    await this.withTransaction('readwrite', [ITEMS, REVIEWS], transaction => {
      transaction.objectStore(REVIEWS).clear()
      transaction.objectStore(ITEMS).clear()
    })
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
          items.createIndex(DATASET_AVAILABLE_INDEX, ['dataset', 'available_at'])
          items.createIndex(DATASET_STAGE_AVAILABLE_INDEX, ['dataset', 'srs_stage', 'available_at'])
          items.createIndex(DATASET_STAGE_LEVEL_INDEX, ['dataset', 'srs_stage', 'level'])
        }
        if (!db.objectStoreNames.contains(REVIEWS)) {
          const reviews = db.createObjectStore(REVIEWS, {
            keyPath: 'id',
            autoIncrement: true,
          })
          reviews.createIndex(REVIEW_ITEM_INDEX, 'item_id')
          reviews.createIndex(DATASET_INDEX, 'dataset')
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

  /** Delete every item in a dataset and its reviews inside one transaction. */
  private async deleteDatasetInTransaction(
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

  private requireDb(): IDBDatabase {
    if (!this.db) {
      throw new Error('IndexedDbStorage.init() must be called before using storage')
    }
    return this.db
  }
}
