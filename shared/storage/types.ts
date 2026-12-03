import type { ItemType, QuestionType } from '../types'

/**
 * A persisted item with its array fields already decoded.
 *
 * This is the shape storage adapters expose; no storage-specific serialized
 * representation leaks through the port.
 */
export interface StoredItem {
  id: number
  dataset: string | null
  type: ItemType
  level: number
  characters: string
  readings: string[]
  meanings: string[]
  audio: string | null
  srs_stage: number
  available_at: number | null
  created_at: number
}

/** An item before it has been assigned an internal id. */
export type NewItem = Omit<StoredItem, 'id'>

/** A persisted review answer. */
export interface ReviewRecord {
  id: number
  item_id: number
  dataset: string | null
  question_type: QuestionType
  input: string
  correct: boolean
  srs_stage_after: number
  answered_at: number
}

/** A review before it has been assigned an internal id. */
export type NewReview = Omit<ReviewRecord, 'id'>

/** Optional paging for list queries. */
export interface ListOptions {
  offset?: number
  afterId?: number
  limit?: number
}

/** Fields a caller may change after an item exists. */
export type ItemPatch = Partial<Pick<StoredItem, 'srs_stage' | 'available_at'>>

/** One item update for a bulk write. */
export interface ItemUpdate {
  id: number
  patch: ItemPatch
}

/** Aggregate item counts for one dataset, used by the dashboard. */
export interface DatasetStatistics {
  dataset: string
  total: number
  newCount: number
  burned: number
  due: number
  /** Counts indexed by SRS stage, from 0 up to the burned stage. */
  stageCounts: number[]
}

/**
 * Persistence port for items and reviews.
 *
 * Methods are async so callers do not depend on how an adapter executes.
 */
export interface Storage {
  init(): Promise<void>
  close(): Promise<void>

  countItems(dataset: string): Promise<number>
  listItems(dataset?: string, options?: ListOptions): Promise<StoredItem[]>
  dueItems(dataset: string, now: number, burnedStage: number, limit: number): Promise<StoredItem[]>
  newItems(dataset: string, limit: number): Promise<StoredItem[]>
  datasetStatistics(now: number, burnedStage: number): Promise<DatasetStatistics[]>
  getItem(id: number): Promise<StoredItem | undefined>
  insertItem(item: NewItem): Promise<number>
  insertItems(items: NewItem[]): Promise<number>
  replaceDataset(dataset: string, items: NewItem[]): Promise<number>
  updateItem(id: number, patch: ItemPatch): Promise<void>
  updateItems(updates: ItemUpdate[]): Promise<void>
  deleteDataset(dataset: string): Promise<void>

  insertReview(review: NewReview): Promise<void>
  listReviews(itemId?: number): Promise<ReviewRecord[]>
  clear(): Promise<void>
}
