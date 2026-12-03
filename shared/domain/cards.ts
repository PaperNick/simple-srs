import type { StoredItem } from '../storage/types'
import type { Card, ResolvedSrsConfig, ReviewAnswerItem, ScheduleResult } from '../types'
import { stageName, stagePosition } from './srs'

/** Map a persisted item to the public card shape used by the UI. */
export function toCard(item: StoredItem): Card {
  return {
    id: item.id,
    type: item.type,
    level: item.level,
    characters: item.characters,
    readings: item.readings,
    meanings: item.meanings,
    audio: item.audio || null,
  }
}

/** Add review SRS state, optionally using a just-computed schedule. */
export function toReviewItem(
  item: StoredItem,
  config: ResolvedSrsConfig,
  schedule?: Pick<ScheduleResult, 'state' | 'stageId' | 'stage' | 'stageName' | 'burned'>
): ReviewAnswerItem {
  const state = schedule?.state ?? item.srs_state
  const stageId = schedule?.stageId ?? item.srs_stage_id
  return {
    ...toCard(item),
    srs_stage: schedule?.stage ?? stagePosition(config, state, stageId),
    srs_state: state,
    srs_stage_id: stageId,
    stage_name: schedule?.stageName ?? stageName(config, state, stageId),
    burned: schedule?.burned ?? state === 'burned',
  }
}
