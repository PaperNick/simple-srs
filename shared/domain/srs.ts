import type {
  DatasetSrsConfig,
  ScheduleResult,
  SrsStage,
  SrsStageCategory,
  SrsStageConfig,
} from '../types'

/**
 * Resolved SRS ladder used by the scheduler. `stages.length` is the burned
 * stage; `srs_stage === -1` means the item has not been learned yet.
 */
export interface ResolvedSrsConfig {
  readonly stages: readonly SrsStage[]
  readonly lapse: {
    readonly resetTo: number
    readonly delay: number
  }
  readonly labels: {
    readonly new: string
    readonly burned: string
  }
}

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY

const DEFAULT_STAGES: readonly SrsStage[] = Object.freeze([
  { name: 'Apprentice I', interval: 1 * HOUR, category: 'apprentice' },
  { name: 'Apprentice II', interval: 4 * HOUR, category: 'apprentice' },
  { name: 'Apprentice III', interval: 8 * HOUR, category: 'apprentice' },
  { name: 'Apprentice IV', interval: 1 * DAY, category: 'apprentice' },
  { name: 'Guru I', interval: 2 * DAY, category: 'guru' },
  { name: 'Guru II', interval: 5 * DAY, category: 'guru' },
  { name: 'Master', interval: 10 * DAY, category: 'master' },
  { name: 'Enlightened', interval: 20 * DAY, category: 'master' },
])

/** Ladder used when a dataset omits `srs` or declares no stages. */
export const DEFAULT_SRS_CONFIG: ResolvedSrsConfig = Object.freeze({
  stages: DEFAULT_STAGES,
  lapse: Object.freeze({ resetTo: 0, delay: 10 * MINUTE }),
  labels: Object.freeze({ new: 'New', burned: 'Burned' }),
})

type DurationUnit = 'ms' | 's' | 'm' | 'h' | 'd' | 'w'

const DURATION_UNITS: Record<DurationUnit, number> = {
  ms: 1,
  s: 1000,
  m: MINUTE,
  h: HOUR,
  d: DAY,
  w: WEEK,
}

const DURATION_PATTERN = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/i

const STAGE_CATEGORIES: ReadonlySet<string> = new Set<SrsStageCategory>([
  'apprentice',
  'guru',
  'master',
])

/** Parse a duration such as "10m", "4h", "1d" into milliseconds. */
export function parseDuration(value: unknown): number {
  const match = typeof value === 'string' ? DURATION_PATTERN.exec(value.trim()) : null
  if (!match) {
    throw new Error(`Invalid SRS interval '${String(value)}'. Use e.g. 60m, 4h, 1d or 20d.`)
  }
  const amount = Number(match[1])
  const unit = DURATION_UNITS[match[2].toLowerCase() as DurationUnit]
  const duration = amount * unit
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`SRS interval '${value}' must be greater than zero.`)
  }
  return Math.round(duration)
}

/** Keep only known dashboard categories; ignore unknown values from JSON. */
function parseCategory(value: unknown): SrsStageCategory | undefined {
  return typeof value === 'string' && STAGE_CATEGORIES.has(value)
    ? (value as SrsStageCategory)
    : undefined
}

/** Resolve one declared stage, filling in a safe name and validated category. */
function resolveStage(stage: SrsStageConfig, index: number): SrsStage {
  const name = typeof stage?.name === 'string' ? stage.name.trim() : ''
  return {
    name: name || `Stage ${index + 1}`,
    interval: parseDuration(stage?.interval),
    category: parseCategory(stage?.category),
  }
}

/** Trim a label, falling back when the value is absent or blank. */
function resolveLabel(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

/** Resolve a dataset's optional SRS config, falling back to the built-in ladder. */
export function resolveSrsConfig(config?: DatasetSrsConfig): ResolvedSrsConfig {
  if (!config || !Array.isArray(config.stages) || config.stages.length === 0) {
    return DEFAULT_SRS_CONFIG
  }

  const stages = config.stages.map(resolveStage)
  const resetTo = config.lapse?.resetTo ?? DEFAULT_SRS_CONFIG.lapse.resetTo
  if (!Number.isInteger(resetTo) || resetTo < 0 || resetTo >= stages.length) {
    throw new Error(`SRS lapse.resetTo must be between 0 and ${stages.length - 1}, got ${resetTo}`)
  }

  return {
    stages,
    lapse: {
      resetTo,
      delay: parseDuration(config.lapse?.delay ?? '10m'),
    },
    labels: {
      new: resolveLabel(config.labels?.new, DEFAULT_SRS_CONFIG.labels.new),
      burned: resolveLabel(config.labels?.burned, DEFAULT_SRS_CONFIG.labels.burned),
    },
  }
}

/** The terminal stage number for a ladder. */
export function burnedStage(config: ResolvedSrsConfig): number {
  return config.stages.length
}

/** Human-readable name for a stage number. */
export function stageName(config: ResolvedSrsConfig, stage: number): string {
  if (stage === -1) {
    return config.labels.new
  }
  if (stage === burnedStage(config)) {
    return config.labels.burned
  }
  return config.stages[stage]?.name ?? 'Unknown'
}

/**
 * Compute the next SRS state for an item after an answer. Pure: the caller is
 * responsible for persisting `stage` and `availableAt`.
 */
export function nextSchedule(
  item: { srs_stage: number },
  correct: boolean,
  config: ResolvedSrsConfig = DEFAULT_SRS_CONFIG,
  now = Date.now()
): ScheduleResult {
  const burned = burnedStage(config)
  let stage: number
  let availableAt: number | null

  if (!correct) {
    stage = config.lapse.resetTo
    availableAt = now + config.lapse.delay
  } else if (item.srs_stage + 1 >= burned) {
    stage = burned
    availableAt = null
  } else {
    stage = item.srs_stage + 1
    availableAt = now + config.stages[stage].interval
  }

  return {
    stage,
    stageName: stageName(config, stage),
    availableAt,
    burned: stage === burned,
  }
}
