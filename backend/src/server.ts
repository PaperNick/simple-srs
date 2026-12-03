import path from 'node:path'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import { open } from './db'
import { grade, gradeCard, NotFoundError, toCard, toReviewItem } from '../../shared/domain'
import { normalizeAfterId, normalizeLimit, normalizeOffset } from '../../shared/storage'
import type { StoredItem } from '../../shared/storage/types'
import type {
  Card,
  DatasetsResponse,
  GradeResult,
  ItemsResponse,
  LessonCompleteResponse,
  PracticeAnswerResponse,
  QuestionType,
  ReviewAnswerResponse,
  ReviewScheduleResponse,
  ReviewStartResponse,
  SrsStageCreateRequest,
  SrsStageDeleteRequest,
  SrsStageUpdateRequest,
  VocabAddResponse,
} from '@shared/types'

const service = await open()
const BACKEND_PORT = process.env.BACKEND_PORT || 3000
const app = express()
const QUESTION_TYPES: readonly QuestionType[] = ['reading', 'meaning', 'self-grade']

app.use(express.json())

// In production (after `npm run build`) serve the bundled React frontend.
const CLIENT_DIST = path.join(import.meta.dirname, '..', '..', 'frontend', 'dist')
app.use(express.static(CLIENT_DIST))

// Serve static files and media referenced by the datasets
const DATA_DIR = process.env.DATA_DIR || path.join(import.meta.dirname, '..', '..', 'data')
app.use('/static', express.static(path.join(DATA_DIR, 'static')))

interface ReviewAnswerBody {
  question_type?: string
  input?: string
  recalled?: boolean
}

interface ReviewScheduleBody {
  correct?: boolean
}

interface VocabAddBody {
  characters?: string
  meanings?: string[]
  readings?: string[]
  level?: number
  dataset?: string
}

/** Parse an optional numeric query parameter, leaving absent values undefined. */
function queryNumber(value: unknown): number | undefined {
  return value === undefined ? undefined : Number(value)
}

/**
 * Read the required dataset id from the query string, responding with 400 when
 * it's missing. No default/fallback dataset is assumed.
 */
function datasetFrom(req: Request, res: Response): string | null {
  const dataset = req.query.dataset
  if (dataset) {
    return String(dataset)
  }
  res.status(400).json({ error: 'dataset is required' })
  return null
}

/** Look up the item referenced by a request body, responding with 404 when absent. */
async function findItemOr404(req: Request, res: Response): Promise<StoredItem | null> {
  const { item_id } = (req.body as { item_id?: number }) || {}
  const item = await service.getItem(item_id ?? -1)
  if (item) {
    return item
  }
  res.status(404).json({ error: 'item not found' })
  return null
}

app.get('/api/stats', async (_req, res) => {
  res.json(await service.stats())
})

app.get('/api/datasets', async (_req, res) => {
  const body: DatasetsResponse = { datasets: await service.datasets() }
  res.json(body)
})

app.get('/api/practice/items', async (req, res) => {
  const dataset = datasetFrom(req, res)
  if (!dataset) {
    return
  }
  const offset = normalizeOffset(queryNumber(req.query.offset))
  const afterId = normalizeAfterId(queryNumber(req.query.afterId))
  const rawLimit = queryNumber(req.query.limit)
  const limit = rawLimit === undefined ? undefined : normalizeLimit(rawLimit)
  const body: ItemsResponse = {
    items: (await service.practiceItems(dataset, { afterId, offset, limit })).map(toCard),
  }
  res.json(body)
})

/** Grade a practice answer. Reuses the same normalizer but never touches SRS. */
app.post('/api/practice/answer', async (req, res) => {
  const item = await findItemOr404(req, res)
  if (!item) {
    return
  }
  const { input } = (req.body as { input?: string }) || {}
  const result = grade(input ?? '', item)
  const body: PracticeAnswerResponse = Array.isArray(result)
    ? { correct: false, accepted: result }
    : { correct: result.correct, accepted: result.accepted }
  res.json(body)
})

/** Add a single vocabulary item. Useful for testing before you supply the dataset. */
app.post('/api/vocab', async (req, res) => {
  const { characters, meanings, readings, level, dataset } = (req.body as VocabAddBody) || {}
  if (!characters) {
    res.status(400).json({ error: 'characters required' })
    return
  }
  if (!dataset) {
    res.status(400).json({ error: 'dataset required' })
    return
  }
  const id = await service.addVocab({ characters, meanings, readings, level, dataset })
  const body: VocabAddResponse = { id, stats: await service.stats() }
  res.status(201).json(body)
})

app.get('/api/lesson/start', async (req, res) => {
  const dataset = datasetFrom(req, res)
  if (!dataset) {
    return
  }
  const body: ItemsResponse = { items: (await service.newItems(5, dataset)).map(toCard) }
  res.json(body)
})

/** Mark the given items as learned and schedule their first review immediately. */
app.post('/api/lesson/complete', async (req, res) => {
  const ids = ((req.body as { item_ids?: number[] }) || {}).item_ids || []
  const learnedCount = await service.learnItems(ids)
  const body: LessonCompleteResponse = { learned: learnedCount }
  res.json(body)
})

/** Validate a client-supplied question type, returning null when invalid. */
function parseQuestionType(value: unknown): QuestionType | null {
  return QUESTION_TYPES.includes(value as QuestionType) ? (value as QuestionType) : null
}

app.get('/api/review/start', async (req, res) => {
  const limit = Math.min(parseInt(String(req.query.limit ?? ''), 10) || 20, 100)
  const dataset = datasetFrom(req, res)
  if (!dataset) {
    return
  }
  // Return the due items as cards. The client turns each card into its
  // reading/meaning steps and decides when the item has fully passed.
  const due: Card[] = (await service.dueItems(limit, dataset)).map(toCard)
  const body: ReviewStartResponse = { due }
  res.json(body)
})

/** Grade a single review answer for feedback. */
app.post('/api/review/answer', async (req, res) => {
  const item = await findItemOr404(req, res)
  if (!item) {
    return
  }
  const body = (req.body as ReviewAnswerBody) || {}
  const question_type = parseQuestionType(body.question_type)
  if (!question_type) {
    res.status(400).json({ error: 'invalid question_type' })
    return
  }
  // A self-grade card is graded by the client's accept/reject decision.
  const result: GradeResult = gradeCard(item, body.input ?? '', question_type, body.recalled)
  await service.recordReview(item, question_type, String(body.input || ''), result.correct)

  const config = await service.srsConfigFor(item.dataset)
  const response: ReviewAnswerResponse = {
    correct: result.correct,
    expected: result.expectedDisplay,
    item: toReviewItem(item, config),
  }
  res.json(response)
})

/**
 * Apply the SRS schedule for an item once its review is decided: advance a stage
 * when every required question type was answered correctly, otherwise reset.
 */
app.post('/api/review/schedule', async (req, res) => {
  const item = await findItemOr404(req, res)
  if (!item) {
    return
  }
  const { correct } = (req.body as ReviewScheduleBody) || {}
  if (typeof correct !== 'boolean') {
    res.status(400).json({ error: 'correct is required' })
    return
  }
  const config = await service.srsConfigFor(item.dataset)
  const schedule = await service.scheduleAfterAnswer(item, correct)
  const response: ReviewScheduleResponse = {
    item: toReviewItem(item, config, schedule),
  }
  res.json(response)
})

/** Read the required dataset id from the URL path. */
function datasetParam(req: Request): string {
  return String(req.params.dataset ?? '')
}

/** Parse a positive integer stage id from the URL. */
function stageIdParam(req: Request): number | null {
  const stageId = Number(req.params.stageId)
  return Number.isInteger(stageId) && stageId > 0 ? stageId : null
}

/** Respond with a typed status for a domain error. */
function sendError(res: Response, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  res.status(error instanceof NotFoundError ? 404 : 400).json({ error: message })
}

/** Read the dataset/stage ids shared by the stage routes, or respond with 400. */
function stageParams(req: Request, res: Response): { dataset: string; stageId: number } | null {
  const dataset = datasetParam(req)
  const stageId = stageIdParam(req)
  if (!dataset || stageId === null) {
    res.status(400).json({ error: 'valid dataset and stageId are required' })
    return null
  }
  return { dataset, stageId }
}

app.get('/api/datasets/:dataset/srs', async (req, res) => {
  const dataset = datasetParam(req)
  if (!dataset) {
    res.status(400).json({ error: 'dataset is required' })
    return
  }
  try {
    res.json(await service.srsConfigFor(dataset))
  } catch (error) {
    sendError(res, error)
  }
})

app.post('/api/datasets/:dataset/srs/stages', async (req, res) => {
  const dataset = datasetParam(req)
  if (!dataset) {
    res.status(400).json({ error: 'dataset is required' })
    return
  }
  const body = (req.body as SrsStageCreateRequest) || {}
  try {
    res.status(201).json(await service.addSrsStage(dataset, body))
  } catch (error) {
    sendError(res, error)
  }
})

app.patch('/api/datasets/:dataset/srs/stages/:stageId', async (req, res) => {
  const params = stageParams(req, res)
  if (!params) {
    return
  }
  const body = (req.body as SrsStageUpdateRequest) || {}
  try {
    res.json(await service.updateSrsStage(params.dataset, params.stageId, body))
  } catch (error) {
    sendError(res, error)
  }
})

app.get('/api/datasets/:dataset/srs/stages/:stageId/impact', async (req, res) => {
  const params = stageParams(req, res)
  if (!params) {
    return
  }
  try {
    res.json(await service.srsStageImpact(params.dataset, params.stageId))
  } catch (error) {
    sendError(res, error)
  }
})

app.delete('/api/datasets/:dataset/srs/stages/:stageId', async (req, res) => {
  const params = stageParams(req, res)
  if (!params) {
    return
  }
  const body = (req.body as SrsStageDeleteRequest) || {}
  if (!body.removal || typeof body.removal.action !== 'string') {
    res.status(400).json({ error: 'removal is required' })
    return
  }
  try {
    res.json(await service.deleteSrsStage(params.dataset, params.stageId, body.removal))
  } catch (error) {
    sendError(res, error)
  }
})

/** SPA fallback: serve the React bundle for any non-API GET (only if built). */
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/static')) {
    return next()
  }
  res.sendFile(path.join(CLIENT_DIST, 'index.html'), err => {
    if (err) {
      res
        .status(404)
        .send('Client not built. Run `npm run build` in frontend/, or use the Vite dev server.')
    }
  })
})

const server = app.listen(BACKEND_PORT, async () => {
  try {
    const stats = await service.stats()
    console.log(`Simple SRS running at http://localhost:${BACKEND_PORT}`)
    for (const ds of stats.datasets) {
      const extra =
        ds.mode === 'srs'
          ? `${ds.new} new, ${ds.learning} learning, ${ds.due} due`
          : `${ds.total} items`
      console.log(`  ${ds.name}: ${extra}`)
    }
    console.log('Press Ctrl+C to stop.')
  } catch (error) {
    console.error('Failed to read startup stats:', error)
  }
})

/** Tear the server and database down cleanly on SIGINT/SIGTERM. */
function shutdown(signal: string) {
  console.log(`\n${signal} received - shutting down…`)
  server.close(async () => {
    try {
      await service.close()
    } catch (_) {}
    console.log('Server stopped.')
    process.exit(0)
  })
  setTimeout(() => process.exit(0), 3000).unref()
}

/** Stay attached to the terminal like `vite`: stop cleanly on Ctrl+C / SIGTERM. */
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => shutdown(signal))
}
