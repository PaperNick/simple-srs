import type { DatasetSource } from '@shared/datasets'
import { grade, gradeCard, toCard, toReviewItem } from '@shared/domain'
import { SrsService } from '@shared/service'
import type { Store } from '@shared/store'
import type { ListOptions, Storage, StoredItem } from '@shared/storage/types'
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
} from '@shared/types'
import { BundledDatasetSource } from '../datasets/bundled-source'
import { IndexedDbStorage } from '../storage/indexeddb'

const LESSON_SIZE = 5
const REVIEW_SIZE = 20

/** Web-mode Store backed by SrsService and IndexedDB. */
export class LocalStore implements Store {
  private readonly service: SrsService
  private ready: Promise<void> | null = null

  constructor(
    storage: Storage = new IndexedDbStorage(),
    source: DatasetSource = new BundledDatasetSource(),
    now: () => number = Date.now
  ) {
    this.service = new SrsService(storage, source, now)
  }

  getDatasets(): Promise<DatasetsResponse> {
    return this.getStats()
  }

  getStats(): Promise<DatasetsResponse> {
    return this.withService(service => service.stats())
  }

  startLesson(dataset: string): Promise<ItemsResponse> {
    return this.withService(async service => ({
      items: (await service.newItems(LESSON_SIZE, dataset)).map(toCard),
    }))
  }

  completeLesson(itemIds: number[]): Promise<LessonCompleteResponse> {
    return this.withService(async service => {
      const learned = await service.learnItems(itemIds)
      return { learned }
    })
  }

  startReview(dataset: string): Promise<ReviewStartResponse> {
    return this.withService(async service => ({
      due: (await service.dueItems(REVIEW_SIZE, dataset)).map(toCard),
    }))
  }

  reviewAnswer(
    itemId: number,
    input: string,
    questionType: QuestionType,
    recalled?: boolean
  ): Promise<ReviewAnswerResponse> {
    return this.withService(async service => {
      const item = await this.requireItem(service, itemId)
      const result = gradeCard(item, input, questionType, recalled)
      await service.recordReview(item, questionType, String(input || ''), result.correct)
      const config = await service.srsConfigFor(item.dataset)
      return {
        correct: result.correct,
        expected: result.expectedDisplay,
        item: toReviewItem(item, config),
      }
    })
  }

  reviewSchedule(itemId: number, correct: boolean): Promise<ReviewScheduleResponse> {
    return this.withService(async service => {
      const item = await this.requireItem(service, itemId)
      const config = await service.srsConfigFor(item.dataset)
      const schedule = await service.scheduleAfterAnswer(item, correct)
      return {
        item: toReviewItem(item, config, schedule),
      }
    })
  }

  getPracticeItems(dataset: string, options?: ListOptions): Promise<ItemsResponse> {
    return this.withService(async service => ({
      items: (await service.practiceItems(dataset, options)).map(toCard),
    }))
  }

  practiceAnswer(itemId: number, input: string): Promise<PracticeAnswerResponse> {
    return this.withService(async service => {
      const item = await this.requireItem(service, itemId)
      const result = grade(input, item)
      return Array.isArray(result)
        ? { correct: false, accepted: result }
        : { correct: result.correct, accepted: result.accepted }
    })
  }

  getSrsConfig(dataset: string): Promise<SrsConfigResponse> {
    return this.withService(service => service.srsConfigFor(dataset))
  }

  addSrsStage(dataset: string, input: SrsStageCreateRequest): Promise<SrsConfigResponse> {
    return this.withService(service => service.addSrsStage(dataset, input))
  }

  updateSrsStage(
    dataset: string,
    stageId: number,
    input: SrsStageUpdateRequest
  ): Promise<SrsConfigResponse> {
    return this.withService(service => service.updateSrsStage(dataset, stageId, input))
  }

  getSrsStageImpact(dataset: string, stageId: number): Promise<SrsStageImpactResponse> {
    return this.withService(service => service.srsStageImpact(dataset, stageId))
  }

  deleteSrsStage(
    dataset: string,
    stageId: number,
    input: SrsStageDeleteRequest
  ): Promise<SrsConfigResponse> {
    return this.withService(service => service.deleteSrsStage(dataset, stageId, input.removal))
  }

  /** Open/seeding happens once, on first use, and is shared by all callers. */
  private async withService<T>(use: (service: SrsService) => Promise<T>): Promise<T> {
    if (!this.ready) {
      // Reset a failed init so later calls can retry.
      this.ready = this.service.init().catch(error => {
        this.ready = null
        throw error
      })
    }
    await this.ready
    return use(this.service)
  }

  private async requireItem(service: SrsService, id: number): Promise<StoredItem> {
    const item = await service.getItem(id)
    if (!item) {
      throw new Error('item not found')
    }
    return item
  }
}

export function createStore(): Store {
  return new LocalStore()
}
