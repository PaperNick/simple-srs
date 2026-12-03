import type {
  ItemType,
  QuestionType,
  ResolvedSrsConfig,
  SrsSeedConfig,
  SrsStageImpact,
  SrsStageInput,
  SrsStagePatch,
  SrsStageRemoval,
  SrsState,
} from '../types'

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
  srs_state: SrsState
  srs_stage_id: number | null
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
  srs_state_after: SrsState
  srs_stage_id: number | null
  srs_stage_name: string | null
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
export type ItemPatch = Partial<Pick<StoredItem, 'srs_state' | 'srs_stage_id' | 'available_at'>>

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
  stageCounts: Map<number, number>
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
  dueItems(dataset: string, now: number, limit: number): Promise<StoredItem[]>
  newItems(dataset: string, limit: number): Promise<StoredItem[]>
  datasetStatistics(now: number): Promise<DatasetStatistics[]>
  getItem(id: number): Promise<StoredItem | undefined>
  insertItem(item: NewItem): Promise<number>
  insertItems(items: NewItem[]): Promise<number>
  replaceDataset(dataset: string, items: NewItem[]): Promise<number>
  updateItem(id: number, patch: ItemPatch): Promise<void>
  updateItems(updates: ItemUpdate[]): Promise<void>
  deleteDataset(dataset: string): Promise<void>

  getSrsConfig(dataset: string): Promise<ResolvedSrsConfig | null>
  seedSrsConfig(dataset: string, seed: SrsSeedConfig): Promise<ResolvedSrsConfig>
  createSrsStage(dataset: string, input: SrsStageInput): Promise<ResolvedSrsConfig>
  updateSrsStage(dataset: string, stageId: number, patch: SrsStagePatch): Promise<ResolvedSrsConfig>
  srsStageImpact(dataset: string, stageId: number, now: number): Promise<SrsStageImpact>
  deleteSrsStage(
    dataset: string,
    stageId: number,
    removal: SrsStageRemoval
  ): Promise<ResolvedSrsConfig>

  insertReview(review: NewReview): Promise<void>
  listReviews(itemId?: number): Promise<ReviewRecord[]>
  clear(): Promise<void>
}
