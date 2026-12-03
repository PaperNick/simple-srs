import type {
  DatasetConfig,
  DatasetItem,
  DatasetSummary,
  DatasetsResponse,
  QuestionType,
  ScheduleResult,
  StageSummary,
} from '../types'
import type { DatasetSource } from '../datasets/types'
import type {
  DatasetStatistics,
  ItemUpdate,
  ListOptions,
  NewItem,
  StoredItem,
  Storage,
} from '../storage/types'
import type { ResolvedSrsConfig } from '../domain/srs'
import { DEFAULT_SRS_CONFIG, burnedStage, nextSchedule, resolveSrsConfig } from '../domain/srs'

export interface AddVocabOptions {
  characters: string
  meanings?: string[]
  readings?: string[]
  level?: number
  audio?: string | null
  dataset?: string | null
}

/**
 * Application service for lessons, reviews, practice, and dashboard stats.
 *
 * It depends only on the storage and dataset-source ports, so it is independent
 * of the concrete implementations.
 */
export class SrsService {
  constructor(
    private readonly storage: Storage,
    private readonly source: DatasetSource,
    private readonly now: () => number = Date.now
  ) {}

  private datasetMapCache: Promise<Map<string, DatasetConfig>> | null = null

  /** Open the storage and seed any registered dataset that has no items yet. */
  async init(seedDatasets = true): Promise<void> {
    await this.storage.init()
    if (seedDatasets) {
      await this.seed()
    }
  }

  async close(): Promise<void> {
    await this.storage.close()
  }

  /** Import the registered decks that are not in storage yet. */
  async seed(): Promise<number> {
    const now = this.now()
    let inserted = 0

    for (const dataset of await this.source.list()) {
      if ((await this.storage.countItems(dataset.id)) > 0) {
        continue
      }
      const items = await this.source.items(dataset)
      inserted += await this.storage.insertItems(
        items.map(item => this.toNewItem(dataset, item, now))
      )
    }

    return inserted
  }

  /** Per-dataset summaries for the dashboard. */
  async datasets(): Promise<DatasetSummary[]> {
    const registered = [...(await this.datasetMap()).values()]
    if (registered.length === 0) {
      return []
    }

    const entries = registered.map(dataset => ({
      dataset,
      config: resolveSrsConfig(dataset.srs),
    }))
    const burnedStages = new Map(
      entries.map(({ dataset, config }) => [dataset.id, burnedStage(config)])
    )
    const stats = await this.storage.datasetStatistics(this.now(), burnedStages)
    const byDataset = new Map(stats.map(entry => [entry.dataset, entry]))
    return entries.map(({ dataset, config }) =>
      this.summarize(dataset, byDataset.get(dataset.id), config)
    )
  }

  async stats(): Promise<DatasetsResponse> {
    return { datasets: await this.datasets() }
  }

  /** Resolve a dataset's SRS ladder, falling back to the app default. */
  async srsConfigFor(datasetId: string | null): Promise<ResolvedSrsConfig> {
    if (!datasetId) {
      return DEFAULT_SRS_CONFIG
    }
    const dataset = (await this.datasetMap()).get(datasetId)
    return resolveSrsConfig(dataset?.srs)
  }

  /** Items currently due for review, oldest due first. */
  async dueItems(limit: number, dataset: string): Promise<StoredItem[]> {
    const config = await this.srsConfigFor(dataset)
    return this.storage.dueItems(dataset, this.now(), burnedStage(config), limit)
  }

  /** Next not-yet-learned items for a lesson. */
  async newItems(limit: number, dataset: string): Promise<StoredItem[]> {
    return this.storage.newItems(dataset, limit)
  }

  /** Every item in a dataset, in insertion order, optionally paged. */
  async practiceItems(dataset: string, options?: ListOptions): Promise<StoredItem[]> {
    return this.storage.listItems(dataset, options)
  }

  async getItem(id: number): Promise<StoredItem | undefined> {
    return this.storage.getItem(id)
  }

  /** Update an item's stage and schedule. */
  async scheduleAfterAnswer(
    item: { id: number; dataset: string | null; srs_stage: number },
    correct: boolean
  ): Promise<ScheduleResult> {
    const config = await this.srsConfigFor(item.dataset)
    const schedule = nextSchedule(item, correct, config, this.now())
    await this.storage.updateItem(item.id, {
      srs_stage: schedule.stage,
      available_at: schedule.availableAt,
    })
    return schedule
  }

  /** Mark new items as learned and schedule their first review immediately. */
  async learnItems(ids: number[], now = this.now()): Promise<number> {
    const updates: ItemUpdate[] = []
    for (const id of ids) {
      const item = await this.storage.getItem(id)
      if (item && item.srs_stage === -1) {
        updates.push({ id, patch: { srs_stage: 0, available_at: now } })
      }
    }
    await this.storage.updateItems(updates)
    return updates.length
  }

  /** Record a graded answer against an item. */
  async recordReview(
    item: Pick<StoredItem, 'id' | 'dataset'>,
    questionType: QuestionType,
    input: string,
    correct: boolean,
    stage: number
  ): Promise<void> {
    await this.storage.insertReview({
      item_id: item.id,
      dataset: item.dataset,
      question_type: questionType,
      input,
      correct,
      srs_stage_after: stage,
      answered_at: this.now(),
    })
  }

  /** Insert one vocabulary item and return its id. */
  async addVocab({
    characters,
    meanings,
    readings,
    level = 1,
    audio = null,
    dataset = null,
  }: AddVocabOptions): Promise<number> {
    return this.storage.insertItem({
      dataset,
      type: 'vocabulary',
      level,
      characters,
      readings: readings || [],
      meanings: meanings || [],
      audio: audio || null,
      srs_stage: -1,
      available_at: null,
      created_at: this.now(),
    })
  }

  /** Replace every item (and its reviews) in a dataset. Used by bulk imports. */
  async replaceVocab(words: DatasetItem[], dataset: string): Promise<number> {
    const now = this.now()
    const items: NewItem[] = words.map(word => ({
      dataset,
      type: 'vocabulary',
      level: word.level || 1,
      characters: word.characters,
      readings: word.readings || [],
      meanings: word.meanings || [],
      audio: word.audio || null,
      srs_stage: -1,
      available_at: null,
      created_at: now,
    }))
    return this.storage.replaceDataset(dataset, items)
  }

  /** Bulk item update used by dataset sync scripts. */
  async updateItems(updates: ItemUpdate[]): Promise<void> {
    await this.storage.updateItems(updates)
  }

  private toNewItem(dataset: DatasetConfig, item: DatasetItem, now: number): NewItem {
    return {
      dataset: dataset.id,
      type: item.type || dataset.type,
      level: item.level || 1,
      characters: item.characters,
      readings: item.readings || [],
      meanings: item.meanings || [],
      audio: item.audio || null,
      srs_stage: -1,
      available_at: null,
      created_at: now,
    }
  }

  private summarize(
    dataset: DatasetConfig,
    stats: DatasetStatistics | undefined,
    config: ResolvedSrsConfig
  ): DatasetSummary {
    const total = stats?.total ?? 0
    const summary: DatasetSummary = { ...dataset, total }
    if (dataset.mode !== 'srs') {
      return summary
    }

    const newCount = stats?.newCount ?? 0
    const burned = stats?.burned ?? 0
    summary.new = newCount
    summary.burned = burned
    summary.learning = total - newCount - burned
    summary.due = stats?.due ?? 0
    summary.stages = config.stages.map((stage, index): StageSummary => ({
      stage: index,
      name: stage.name,
      count: stats?.stageCounts[index] ?? 0,
      category: stage.category,
    }))
    return summary
  }

  /** Cache the registry so per-answer config lookups stay cheap; retry on failure. */
  private datasetMap(): Promise<Map<string, DatasetConfig>> {
    this.datasetMapCache ??= this.source
      .list()
      .then(datasets => new Map(datasets.map(dataset => [dataset.id, dataset])))
      .catch(error => {
        this.datasetMapCache = null
        throw error
      })
    return this.datasetMapCache
  }
}
