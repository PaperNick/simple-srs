import type { StoredItem } from '../storage/types'
import type { Card, ReviewAnswerItem } from '../types'
import { BURNED_STAGE, stageName } from './srs'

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

/** Add review SRS state; defaults to the item's current stage. */
export function toReviewItem(
  item: StoredItem,
  stage = item.srs_stage,
  name = stageName(stage),
  burned = stage === BURNED_STAGE
): ReviewAnswerItem {
  return {
    ...toCard(item),
    srs_stage: stage,
    stage_name: name,
    burned,
  }
}
