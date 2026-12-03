import type { StoredItem } from '../storage/types'
import type { Card, ReviewAnswerItem, ScheduleResult } from '../types'
import type { ResolvedSrsConfig } from './srs'
import { burnedStage, stageName } from './srs'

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
  schedule?: Pick<ScheduleResult, 'stage' | 'stageName' | 'burned'>
): ReviewAnswerItem {
  const stage = schedule?.stage ?? item.srs_stage
  return {
    ...toCard(item),
    srs_stage: stage,
    stage_name: schedule?.stageName ?? stageName(config, stage),
    burned: schedule?.burned ?? stage === burnedStage(config),
  }
}
