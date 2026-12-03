import type {
  DatasetSrsConfig,
  ResolvedSrsConfig,
  ScheduleResult,
  SrsSeedConfig,
  SrsSeedStage,
  SrsStage,
  SrsStageColor,
  SrsStageConfig,
  SrsState,
} from '../types'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY

const DEFAULT_STAGES: readonly SrsSeedStage[] = Object.freeze([
  { name: 'Apprentice I', interval: 1 * HOUR, color: 'purple' },
  { name: 'Apprentice II', interval: 4 * HOUR, color: 'purple' },
  { name: 'Apprentice III', interval: 8 * HOUR, color: 'purple' },
  { name: 'Apprentice IV', interval: 1 * DAY, color: 'purple' },
  { name: 'Guru I', interval: 2 * DAY, color: 'gold' },
  { name: 'Guru II', interval: 5 * DAY, color: 'gold' },
  { name: 'Master', interval: 10 * DAY, color: 'blue' },
  { name: 'Enlightened', interval: 20 * DAY, color: 'teal' },
])

/** Seed used when a dataset omits `srs` or declares no stages. */
export const DEFAULT_SRS_SEED: SrsSeedConfig = Object.freeze({
  stages: DEFAULT_STAGES,
  lapseResetPosition: 0,
  lapseDelay: 10 * MINUTE,
  newLabel: 'New',
  burnedLabel: 'Burned',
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

const FORMAT_UNITS: ReadonlyArray<readonly [DurationUnit, number]> = [
  ['w', WEEK],
  ['d', DAY],
  ['h', HOUR],
  ['m', MINUTE],
  ['s', 1000],
  ['ms', 1],
]

/** Colours a stage may use; also the order shown in the stage editor. */
export const SRS_STAGE_COLORS: readonly SrsStageColor[] = [
  'purple',
  'blue',
  'teal',
  'green',
  'gold',
  'orange',
  'red',
  'pink',
]

const STAGE_COLORS: ReadonlySet<string> = new Set(SRS_STAGE_COLORS)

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

/** Format milliseconds using the largest whole unit that fits. */
export function formatDuration(value: number): string {
  for (const [unit, size] of FORMAT_UNITS) {
    if (value >= size && value % size === 0) {
      return `${value / size}${unit}`
    }
  }
  return `${value}ms`
}

/** Keep only predefined dashboard colours; ignore unknown values from JSON. */
export function parseSrsColor(value: unknown): SrsStageColor | undefined {
  return typeof value === 'string' && STAGE_COLORS.has(value) ? (value as SrsStageColor) : undefined
}

/** Resolve one declared stage, filling in a safe name and validated color. */
function resolveSeedStage(stage: SrsStageConfig, index: number): SrsSeedStage {
  const name = typeof stage?.name === 'string' ? stage.name.trim() : ''
  return {
    name: name || `Stage ${index + 1}`,
    interval: parseDuration(stage?.interval),
    color: parseSrsColor(stage?.color),
  }
}

/** Trim a label, falling back when the value is absent or blank. */
function resolveLabel(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

/** Resolve a dataset's optional SRS seed config, falling back to the built-in ladder. */
export function resolveSeedConfig(config?: DatasetSrsConfig): SrsSeedConfig {
  if (!config || !Array.isArray(config.stages) || config.stages.length === 0) {
    return DEFAULT_SRS_SEED
  }

  const stages = config.stages.map(resolveSeedStage)
  const resetPosition = config.lapse?.resetTo ?? DEFAULT_SRS_SEED.lapseResetPosition
  if (!Number.isInteger(resetPosition) || resetPosition < 0 || resetPosition >= stages.length) {
    throw new Error(
      `SRS lapse.resetTo must be between 0 and ${stages.length - 1}, got ${resetPosition}`
    )
  }

  return {
    stages,
    lapseResetPosition: resetPosition,
    lapseDelay: parseDuration(config.lapse?.delay ?? '10m'),
    newLabel: resolveLabel(config.labels?.new, DEFAULT_SRS_SEED.newLabel),
    burnedLabel: resolveLabel(config.labels?.burned, DEFAULT_SRS_SEED.burnedLabel),
  }
}

/** Runtime fallback for items that are not attached to a dataset. */
export function defaultSrsConfig(dataset = ''): ResolvedSrsConfig {
  return {
    dataset,
    stages: DEFAULT_STAGES.map((stage, index) => ({
      id: -(index + 1),
      position: index,
      ...stage,
    })),
    lapse: {
      resetTo: -(DEFAULT_SRS_SEED.lapseResetPosition + 1),
      delay: DEFAULT_SRS_SEED.lapseDelay,
    },
    labels: {
      new: DEFAULT_SRS_SEED.newLabel,
      burned: DEFAULT_SRS_SEED.burnedLabel,
    },
    version: 0,
  }
}

/** Find a stage by its stable id, ignoring null ids from new/burned items. */
function findStage(config: ResolvedSrsConfig, stageId: number | null): SrsStage | undefined {
  return stageId === null ? undefined : config.stages.find(stage => stage.id === stageId)
}

/** Human-readable name for an item's current SRS state. */
export function stageName(
  config: ResolvedSrsConfig,
  state: SrsState,
  stageId: number | null
): string {
  if (state === 'new') {
    return config.labels.new
  }
  if (state === 'burned') {
    return config.labels.burned
  }
  return findStage(config, stageId)?.name ?? 'Unknown'
}

/** Display position for an item's current SRS state. */
export function stagePosition(
  config: ResolvedSrsConfig,
  state: SrsState,
  stageId: number | null
): number {
  if (state === 'new') {
    return -1
  }
  if (state === 'burned') {
    return config.stages.length
  }
  return findStage(config, stageId)?.position ?? -1
}

/** Build the terminal (burned) schedule for a ladder. */
function burnedSchedule(config: ResolvedSrsConfig): ScheduleResult {
  return {
    state: 'burned',
    stageId: null,
    stage: config.stages.length,
    stageName: config.labels.burned,
    availableAt: null,
    burned: true,
  }
}

/** Build the schedule for an item sitting on a learning stage. */
function learningSchedule(stage: SrsStage, availableAt: number): ScheduleResult {
  return {
    state: 'learning',
    stageId: stage.id,
    stage: stage.position,
    stageName: stage.name,
    availableAt,
    burned: false,
  }
}

/**
 * Compute the next SRS state for an item after an answer. Pure: the caller is
 * responsible for persisting the returned state and `availableAt`.
 */
export function nextSchedule(
  item: { srs_state: SrsState; srs_stage_id: number | null },
  correct: boolean,
  config: ResolvedSrsConfig,
  now = Date.now()
): ScheduleResult {
  if (item.srs_state === 'burned') {
    return burnedSchedule(config)
  }

  if (!correct) {
    const resetStage = findStage(config, config.lapse.resetTo) ?? config.stages[0]
    return resetStage
      ? learningSchedule(resetStage, now + config.lapse.delay)
      : burnedSchedule(config)
  }

  const currentIndex = config.stages.findIndex(stage => stage.id === item.srs_stage_id)
  const next = currentIndex >= 0 ? config.stages[currentIndex + 1] : config.stages[0]
  return next ? learningSchedule(next, now + next.interval) : burnedSchedule(config)
}
