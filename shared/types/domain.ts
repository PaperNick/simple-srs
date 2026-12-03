/**
 * Shared domain types for Simple SRS.
 *
 * These describe the three core concepts the app is built on:
 *   - datasets (the registry entries that become decks in the UI)
 *   - cards    (the public item shape returned to the client)
 *   - items    (the full database row behind each card)
 *
 * Only types live here; there are no runtime exports, so importing them is
 * free in both the backend and the frontend.
 */

/** The kind of content an item represents. */
export type ItemType = 'character' | 'vocabulary'

/** How a deck behaves: endless practice, or stage-based spaced repetition. */
export type DatasetMode = 'practice' | 'srs'

/** The question forms a review can ask. 'self-grade' cards are graded by the user (accept/reject). */
export type QuestionType = 'reading' | 'meaning' | 'self-grade'

/** A session mode selected from the dashboard. */
export type SessionMode = 'lesson' | 'review'

/** The UI colour theme. */
export type Theme = 'dark' | 'light' | 'system'

/** Predefined colour for an SRS stage in the dashboard. */
export type SrsStageColor =
  'purple' | 'blue' | 'teal' | 'green' | 'gold' | 'orange' | 'red' | 'pink'

/** Lifecycle state of an item in an SRS dataset. */
export type SrsState = 'new' | 'learning' | 'burned'

/** One stage as declared in a dataset's `srs.stages` array. */
export interface SrsStageConfig {
  name: string
  interval: string
  color?: SrsStageColor
}

/** Optional per-dataset SRS configuration used to seed the database. */
export interface DatasetSrsConfig {
  stages: SrsStageConfig[]
  lapse?: {
    resetTo?: number
    delay?: string
  }
  labels?: {
    new?: string
    burned?: string
  }
}

/** A single entry in `data/datasets.json` (one deck). */
export interface DatasetConfig {
  id: string
  name: string
  language: string
  file: string
  mode: DatasetMode
  type: ItemType
  badge?: string
  description?: string
  srs?: DatasetSrsConfig
}

/** A single item as declared in a dataset JSON file (`data/<file>.json`). */
export interface DatasetItem {
  type: ItemType
  characters: string
  meanings?: string[]
  readings: string[]
  level: number
  audio: string | null
}

/** A persisted SRS stage with stable identity; `interval` is milliseconds. */
export interface SrsStage {
  id: number
  position: number
  name: string
  interval: number
  color?: SrsStageColor
}

/** One resolved stage used when seeding a dataset's SRS config. */
export interface SrsSeedStage {
  name: string
  interval: number
  color?: SrsStageColor
}

/** Seed data used the first time a dataset's SRS config is persisted. */
export interface SrsSeedConfig {
  stages: readonly SrsSeedStage[]
  lapseResetPosition: number
  lapseDelay: number
  newLabel: string
  burnedLabel: string
}

/** Patch for an existing stage; intervals are milliseconds. */
export interface SrsStagePatch {
  name?: string
  interval?: number
  color?: SrsStageColor | null
}

/** Input for a new stage appended to the end of a dataset's ladder. */
export interface SrsStageInput {
  name: string
  interval: number
  color?: SrsStageColor
}

/** A resolved dataset SRS configuration read from storage. */
export interface ResolvedSrsConfig {
  dataset: string
  stages: SrsStage[]
  lapse: {
    resetTo: number | null
    delay: number
  }
  labels: {
    new: string
    burned: string
  }
  version: number
}

/** How items in a deleted stage should be handled. */
export type SrsStageRemoval =
  { action: 'move'; targetStageId: number } | { action: 'burn' } | { action: 'reset-new' }

/** Counts shown before deleting a stage. */
export interface SrsStageImpact {
  learning: number
  due: number
}

/** A per-stage count in the dashboard breakdown. */
export interface StageSummary {
  id: number
  stage: number
  name: string
  count: number
  color?: SrsStageColor
}

/** A dataset summary as returned by `/api/datasets` and `/api/stats`. */
export interface DatasetSummary extends DatasetConfig {
  total: number
  new?: number
  learning?: number
  due?: number
  burned?: number
  stages?: StageSummary[]
}

/** The public card shape returned to the client (no internal SRS fields). */
export interface Card {
  id: number
  type: ItemType
  level: number
  characters: string
  readings: string[]
  meanings: string[]
  audio: string | null
}

/** A review card: a card plus the question to ask for it. */
export interface ReviewCard extends Card {
  question_type: QuestionType
}

/** The result of grading a reading/meaning answer. */
export interface GradeResult {
  correct: boolean
  accepted: string[]
  expectedDisplay: string
}

/** The SRS scheduling result produced after a review answer. */
export interface ScheduleResult {
  state: SrsState
  stageId: number | null
  stage: number
  stageName: string
  availableAt: number | null
  burned: boolean
}
