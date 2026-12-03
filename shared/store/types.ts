import type { ListOptions } from '../storage/types'
import type {
  DatasetsResponse,
  ItemsResponse,
  LessonCompleteResponse,
  PracticeAnswerResponse,
  QuestionType,
  ReviewAnswerResponse,
  ReviewScheduleResponse,
  ReviewStartResponse,
  SrsConfigResponse,
  SrsStageCreateRequest,
  SrsStageDeleteRequest,
  SrsStageImpactResponse,
  SrsStageUpdateRequest,
} from '../types'

/**
 * The contract the UI depends on.
 *
 * Server mode resolves it to `HttpStore` (REST), web mode to `LocalStore`
 * (SrsService + IndexedDB). The UI cannot tell which mode it is running in.
 */
export interface Store {
  getDatasets(): Promise<DatasetsResponse>
  getStats(): Promise<DatasetsResponse>

  startLesson(dataset: string): Promise<ItemsResponse>
  completeLesson(itemIds: number[]): Promise<LessonCompleteResponse>

  startReview(dataset: string): Promise<ReviewStartResponse>
  reviewAnswer(
    itemId: number,
    input: string,
    questionType: QuestionType,
    recalled?: boolean
  ): Promise<ReviewAnswerResponse>
  reviewSchedule(itemId: number, correct: boolean): Promise<ReviewScheduleResponse>

  getPracticeItems(dataset: string, options?: ListOptions): Promise<ItemsResponse>
  practiceAnswer(itemId: number, input: string): Promise<PracticeAnswerResponse>

  getSrsConfig(dataset: string): Promise<SrsConfigResponse>
  addSrsStage(dataset: string, input: SrsStageCreateRequest): Promise<SrsConfigResponse>
  updateSrsStage(
    dataset: string,
    stageId: number,
    input: SrsStageUpdateRequest
  ): Promise<SrsConfigResponse>
  getSrsStageImpact(dataset: string, stageId: number): Promise<SrsStageImpactResponse>
  deleteSrsStage(
    dataset: string,
    stageId: number,
    input: SrsStageDeleteRequest
  ): Promise<SrsConfigResponse>
}
