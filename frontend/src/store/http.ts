import type { Store } from '@shared/store'
import type { ListOptions } from '@shared/storage/types'
import type {
  DatasetsResponse,
  ItemsResponse,
  LessonCompleteResponse,
  PracticeAnswerResponse,
  QuestionType,
  ReviewAnswerResponse,
  ReviewScheduleResponse,
  ReviewStartResponse,
} from '@shared/types'

/** Perform a fetch and return the parsed JSON, throwing on a non-OK status. */
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options)
  if (!response.ok) {
    const status = `${response.status} ${response.statusText}`.trim()
    throw new Error(`Request failed: ${status} (${path})`)
  }
  return (await response.json()) as T
}

/** Build fetch options for a JSON POST request. */
function postJson(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

/** Build a dataset-scoped query path. */
function datasetPath(path: string, dataset: string): string {
  return `${path}?dataset=${encodeURIComponent(dataset)}`
}

/** Server-mode Store for the Express API; the only module that knows `/api`. */
export class HttpStore implements Store {
  getDatasets(): Promise<DatasetsResponse> {
    return request<DatasetsResponse>('/api/datasets')
  }

  getStats(): Promise<DatasetsResponse> {
    return request<DatasetsResponse>('/api/stats')
  }

  startLesson(dataset: string): Promise<ItemsResponse> {
    return request<ItemsResponse>(datasetPath('/api/lesson/start', dataset))
  }

  completeLesson(itemIds: number[]): Promise<LessonCompleteResponse> {
    return request<LessonCompleteResponse>('/api/lesson/complete', postJson({ item_ids: itemIds }))
  }

  startReview(dataset: string): Promise<ReviewStartResponse> {
    return request<ReviewStartResponse>(datasetPath('/api/review/start', dataset))
  }

  reviewAnswer(
    itemId: number,
    input: string,
    questionType: QuestionType,
    recalled?: boolean
  ): Promise<ReviewAnswerResponse> {
    return request<ReviewAnswerResponse>(
      '/api/review/answer',
      postJson({ item_id: itemId, input, question_type: questionType, recalled })
    )
  }

  reviewSchedule(itemId: number, correct: boolean): Promise<ReviewScheduleResponse> {
    return request<ReviewScheduleResponse>(
      '/api/review/schedule',
      postJson({ item_id: itemId, correct })
    )
  }

  getPracticeItems(dataset: string, options?: ListOptions): Promise<ItemsResponse> {
    const params = new URLSearchParams({ dataset })
    if (options?.afterId !== undefined) {
      params.set('afterId', String(options.afterId))
    }
    if (options?.offset !== undefined) {
      params.set('offset', String(options.offset))
    }
    if (options?.limit !== undefined) {
      params.set('limit', String(options.limit))
    }
    return request<ItemsResponse>(`/api/practice/items?${params}`)
  }

  practiceAnswer(itemId: number, input: string): Promise<PracticeAnswerResponse> {
    return request<PracticeAnswerResponse>(
      '/api/practice/answer',
      postJson({ item_id: itemId, input })
    )
  }
}

export function createStore(): Store {
  return new HttpStore()
}
