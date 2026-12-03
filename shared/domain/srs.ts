import type { ScheduleResult, SrsStage } from '../types'

/**
 * SRS stages. Index == srs_stage.
 * A stage's interval is how long you wait AFTER being promoted to it before
 * the next review. srs_stage === BURNED_STAGE means the item is finished.
 */
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

const STAGES: SrsStage[] = [
  { name: 'Apprentice I', interval: 1 * HOUR },
  { name: 'Apprentice II', interval: 4 * HOUR },
  { name: 'Apprentice III', interval: 8 * HOUR },
  { name: 'Apprentice IV', interval: 1 * DAY },
  { name: 'Guru I', interval: 2 * DAY },
  { name: 'Guru II', interval: 5 * DAY },
  { name: 'Master', interval: 10 * DAY },
  { name: 'Enlightened', interval: 20 * DAY },
]

const BURNED_STAGE = STAGES.length
const RE_AGAIN_DELAY = 10 * 60 * 1000 // 10 min after a miss

/** Human-readable name for a stage number. */
function stageName(stage: number): string {
  if (stage === BURNED_STAGE) {
    return 'Burned'
  }
  if (stage === -1) {
    return 'New'
  }
  return STAGES[stage]?.name ?? 'Unknown'
}

/**
 * Compute the next SRS state for an item after an answer. Pure: the caller is
 * responsible for persisting `stage` and `availableAt`.
 */
function nextSchedule(
  item: { srs_stage: number },
  correct: boolean,
  now = Date.now()
): ScheduleResult {
  let stage: number
  let availableAt: number | null

  if (!correct) {
    stage = 0
    availableAt = now + RE_AGAIN_DELAY
  } else if (item.srs_stage + 1 >= BURNED_STAGE) {
    stage = BURNED_STAGE
    availableAt = null
  } else {
    stage = item.srs_stage + 1
    availableAt = now + STAGES[stage].interval
  }

  return {
    stage,
    stageName: stageName(stage),
    availableAt,
    burned: stage === BURNED_STAGE,
  }
}

export { STAGES, BURNED_STAGE, stageName, nextSchedule }
