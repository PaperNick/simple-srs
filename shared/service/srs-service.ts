import type {
  DatasetConfig,
  DatasetItem,
  DatasetSummary,
  DatasetsResponse,
  QuestionType,
  ResolvedSrsConfig,
  ScheduleResult,
  SrsStageCreateRequest,
  SrsStageImpactResponse,
  SrsStageInput,
  SrsStagePatch,
  SrsStageRemoval,
  SrsStageUpdateRequest,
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
import { NotFoundError } from '../domain/errors'
import {
  defaultSrsConfig,
  nextSchedule,
  parseDuration,
  parseSrsColor,
  resolveSeedConfig,
  stageName,
} from '../domain/srs'

/** Reserved dataset id used when an item has no dataset. */
const DEFAULT_CONFIG_DATASET = '__default__'

/** Narrow an untrusted removal action before handing it to storage. */
function isRemovalAction(action: unknown): action is SrsStageRemoval['action'] {
  return action === 'move' || action === 'burn' || action === 'reset-new'
}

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
      await this.seedSrsConfigs()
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
      // Check for any existing item without scanning the whole dataset.
      const existing = await this.storage.listItems(dataset.id, { limit: 1 })
      if (existing.length > 0) {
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

    const stats = await this.storage.datasetStatistics(this.now())
    const byDataset = new Map(stats.map(entry => [entry.dataset, entry]))
    return Promise.all(
      registered.map(async dataset => {
        const config =
          dataset.mode === 'srs'
            ? await this.ensureSrsConfig(dataset.id)
            : defaultSrsConfig(dataset.id)
        return this.summarize(dataset, byDataset.get(dataset.id), config)
      })
    )
  }

  async stats(): Promise<DatasetsResponse> {
    return { datasets: await this.datasets() }
  }

  /** Resolve a dataset's persisted SRS config, seeding it on first use. */
  async srsConfigFor(datasetId: string | null): Promise<ResolvedSrsConfig> {
    return this.ensureSrsConfig(datasetId ?? DEFAULT_CONFIG_DATASET)
  }

  /** Append a new stage to a dataset's ladder. */
  async addSrsStage(datasetId: string, input: SrsStageCreateRequest): Promise<ResolvedSrsConfig> {
    const stage = this.normalizeStageInput(input)
    await this.ensureSrsConfig(datasetId)
    return this.storage.createSrsStage(datasetId, stage)
  }

  /** Rename a stage or change its interval/color. */
  async updateSrsStage(
    datasetId: string,
    stageId: number,
    input: SrsStageUpdateRequest
  ): Promise<ResolvedSrsConfig> {
    const patch = this.normalizeStagePatch(input)
    if (Object.keys(patch).length === 0) {
      throw new Error('No stage fields provided')
    }
    await this.ensureSrsConfig(datasetId)
    return this.storage.updateSrsStage(datasetId, stageId, patch)
  }

  /** Count the items that a stage deletion would affect. */
  async srsStageImpact(datasetId: string, stageId: number): Promise<SrsStageImpactResponse> {
    const config = await this.ensureSrsConfig(datasetId)
    const stage = config.stages.find(candidate => candidate.id === stageId)
    if (!stage) {
      throw new NotFoundError(`SRS stage ${stageId} not found in dataset '${datasetId}'`)
    }
    const impact = await this.storage.srsStageImpact(datasetId, stageId, this.now())
    return { stageId, stageName: stage.name, ...impact }
  }

  /** Delete a stage and move, burn, or reset the items that were in it. */
  async deleteSrsStage(
    datasetId: string,
    stageId: number,
    removal: SrsStageRemoval
  ): Promise<ResolvedSrsConfig> {
    if (!removal || !isRemovalAction(removal.action)) {
      throw new Error('Invalid stage removal action')
    }
    await this.ensureSrsConfig(datasetId)
    return this.storage.deleteSrsStage(datasetId, stageId, removal)
  }

  /** Items currently due for review, oldest due first. */
  async dueItems(limit: number, dataset: string): Promise<StoredItem[]> {
    return this.storage.dueItems(dataset, this.now(), limit)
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
    item: Pick<StoredItem, 'id' | 'dataset' | 'srs_state' | 'srs_stage_id'>,
    correct: boolean
  ): Promise<ScheduleResult> {
    const config = await this.srsConfigFor(item.dataset)
    const schedule = nextSchedule(item, correct, config, this.now())
    await this.storage.updateItem(item.id, {
      srs_state: schedule.state,
      srs_stage_id: schedule.stageId,
      available_at: schedule.availableAt,
    })
    return schedule
  }

  /** Mark new items as learned and schedule their first review immediately. */
  async learnItems(ids: number[], now = this.now()): Promise<number> {
    if (ids.length === 0) {
      return 0
    }

    const updates: ItemUpdate[] = []
    const configs = new Map<string, ResolvedSrsConfig>()

    for (const id of ids) {
      const item = await this.storage.getItem(id)
      if (!item || item.srs_state !== 'new') {
        continue
      }

      const datasetId = item.dataset ?? ''
      let config = configs.get(datasetId)
      if (!config) {
        config = await this.srsConfigFor(item.dataset)
        configs.set(datasetId, config)
      }

      const first = config.stages[0]
      if (!first) {
        continue
      }
      updates.push({
        id,
        patch: { srs_state: 'learning', srs_stage_id: first.id, available_at: now },
      })
    }

    await this.storage.updateItems(updates)
    return updates.length
  }

  /** Record a graded answer against an item. */
  async recordReview(
    item: Pick<StoredItem, 'id' | 'dataset' | 'srs_state' | 'srs_stage_id'>,
    questionType: QuestionType,
    input: string,
    correct: boolean
  ): Promise<void> {
    const config = await this.srsConfigFor(item.dataset)
    await this.storage.insertReview({
      item_id: item.id,
      dataset: item.dataset,
      question_type: questionType,
      input,
      correct,
      srs_state_after: item.srs_state,
      srs_stage_id: item.srs_stage_id,
      srs_stage_name: stageName(config, item.srs_state, item.srs_stage_id),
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
      srs_state: 'new',
      srs_stage_id: null,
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
      srs_state: 'new',
      srs_stage_id: null,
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
      srs_state: 'new',
      srs_stage_id: null,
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
    summary.stages = config.stages.map((stage): StageSummary => ({
      id: stage.id,
      stage: stage.position,
      name: stage.name,
      count: stats?.stageCounts.get(stage.id) ?? 0,
      color: stage.color,
    }))
    return summary
  }

  private async seedSrsConfigs(): Promise<void> {
    for (const dataset of await this.source.list()) {
      if (dataset.mode === 'srs') {
        await this.ensureSrsConfig(dataset.id)
      }
    }
  }

  private async ensureSrsConfig(datasetId: string): Promise<ResolvedSrsConfig> {
    const existing = await this.storage.getSrsConfig(datasetId)
    if (existing) {
      return existing
    }
    const dataset = (await this.datasetMap()).get(datasetId)
    return this.storage.seedSrsConfig(datasetId, resolveSeedConfig(dataset?.srs))
  }

  private normalizeStageName(value: unknown): string {
    const name = typeof value === 'string' ? value.trim() : ''
    if (!name) {
      throw new Error('Stage name is required')
    }
    return name
  }

  private normalizeStageInput(input: SrsStageCreateRequest): SrsStageInput {
    return {
      name: this.normalizeStageName(input.name),
      interval: parseDuration(input.interval),
      color: parseSrsColor(input.color),
    }
  }

  private normalizeStagePatch(input: SrsStageUpdateRequest): SrsStagePatch {
    const patch: SrsStagePatch = {}
    if (input.name !== undefined) {
      patch.name = this.normalizeStageName(input.name)
    }
    if (input.interval !== undefined) {
      patch.interval = parseDuration(input.interval)
    }
    if (input.color !== undefined) {
      patch.color = input.color === null ? null : (parseSrsColor(input.color) ?? null)
    }
    return patch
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
