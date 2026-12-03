import { useCallback, useEffect, useRef, useState } from 'react'
import { formatDuration, parseDuration, SRS_STAGE_COLORS } from '@shared/domain'
import type { ResolvedSrsConfig, SrsStage, SrsStageColor, SrsStageRemoval } from '@shared/types'
import { store } from '../store'

type RemovalAction = 'move' | 'burn' | 'reset-new'

interface StageDraft {
  name: string
  interval: string
  color: SrsStageColor | ''
}

interface NewStageDraft {
  key: string
  draft: StageDraft
}

interface DeletePrompt {
  stageId: number
  stageName: string
  learning: number
  due: number
}

interface SrsStageEditorProps {
  dataset: string | null
  onClose: () => void
  onSaved: () => void
}

interface StageFieldsProps {
  label: string
  draft: StageDraft
  disabled?: boolean
  isNew?: boolean
  onChange: (patch: Partial<StageDraft>) => void
}

interface ExistingStageRowProps {
  stage: SrsStage
  draft: StageDraft
  busy: boolean
  pending: boolean
  canDelete: boolean
  onChange: (patch: Partial<StageDraft>) => void
  onDelete: () => void
  onUndo: () => void
}

interface NewStageRowProps {
  draft: StageDraft
  busy: boolean
  canRemove: boolean
  onChange: (patch: Partial<StageDraft>) => void
  onRemove: () => void
}

interface DeletePanelProps {
  prompt: DeletePrompt
  config: ResolvedSrsConfig
  action: RemovalAction
  targetStageId: string
  targets: SrsStage[]
  busy: boolean
  onActionChange: (action: RemovalAction) => void
  onTargetChange: (stageId: string) => void
  onCancel: () => void
  onConfirm: () => void
}

const EMPTY_DRAFT: StageDraft = { name: '', interval: '', color: '' }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function colorLabel(color: SrsStageColor): string {
  return color.charAt(0).toUpperCase() + color.slice(1)
}

function parseColor(value: string): SrsStageColor | '' {
  return SRS_STAGE_COLORS.includes(value as SrsStageColor) ? (value as SrsStageColor) : ''
}

function toDraft(stage: SrsStage): StageDraft {
  return {
    name: stage.name,
    interval: formatDuration(stage.interval),
    color: stage.color ?? '',
  }
}

function draftsFrom(config: ResolvedSrsConfig): Record<number, StageDraft> {
  return Object.fromEntries(config.stages.map(stage => [stage.id, toDraft(stage)]))
}

function sameDraft(stage: SrsStage, draft: StageDraft): boolean {
  try {
    return (
      stage.name === draft.name &&
      stage.interval === parseDuration(draft.interval) &&
      (stage.color ?? '') === draft.color
    )
  } catch {
    return false
  }
}

/** Return the first validation message, or null when the draft is valid. */
function validateDraft(draft: StageDraft): string | null {
  if (!draft.name.trim()) {
    return 'Every stage needs a name'
  }
  if (!draft.interval.trim()) {
    return 'Every stage needs an interval'
  }
  try {
    parseDuration(draft.interval)
    return null
  } catch (error) {
    return errorMessage(error)
  }
}

function isStageDraft(draft: StageDraft | undefined): draft is StageDraft {
  return draft !== undefined
}

function hasChanges(
  config: ResolvedSrsConfig | null,
  drafts: Record<number, StageDraft>,
  newStages: NewStageDraft[],
  deletions: Record<number, SrsStageRemoval>
): boolean {
  if (newStages.length > 0 || Object.keys(deletions).length > 0) {
    return true
  }
  return (config?.stages ?? []).some(stage => {
    const draft = drafts[stage.id]
    return draft !== undefined && !sameDraft(stage, draft)
  })
}

/** The name/interval/color controls shared by existing and new stage rows. */
function StageFields({ label, draft, disabled, isNew, onChange }: StageFieldsProps) {
  return (
    <>
      <input
        className="stage-input stage-input-name"
        aria-label={`${label} name`}
        placeholder={isNew ? 'Stage name' : undefined}
        value={draft.name}
        disabled={disabled}
        onChange={event => onChange({ name: event.target.value })}
      />
      <input
        className="stage-input stage-input-interval"
        aria-label={`${label} interval`}
        placeholder={isNew ? 'e.g. 2d' : undefined}
        value={draft.interval}
        disabled={disabled}
        onChange={event => onChange({ interval: event.target.value })}
      />
      <select
        className="stage-input stage-input-color"
        aria-label={`${label} color`}
        value={draft.color}
        disabled={disabled}
        onChange={event => onChange({ color: parseColor(event.target.value) })}
      >
        <option value="">No color</option>
        {SRS_STAGE_COLORS.map(color => (
          <option key={color} value={color}>
            {colorLabel(color)}
          </option>
        ))}
      </select>
    </>
  )
}

/** One persisted stage row, including its pending-deletion state. */
function ExistingStageRow({
  stage,
  draft,
  busy,
  pending,
  canDelete,
  onChange,
  onDelete,
  onUndo,
}: ExistingStageRowProps) {
  return (
    <div className={`stage-editor-row ${pending ? 'pending-delete' : ''}`}>
      <span className="stage-editor-index">{stage.position + 1}</span>
      <StageFields
        label={`Stage ${stage.position + 1}`}
        draft={draft}
        disabled={pending || busy}
        onChange={onChange}
      />
      {pending ? (
        <button
          type="button"
          className="btn btn-secondary stage-editor-btn"
          disabled={busy}
          onClick={onUndo}
        >
          Undo
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-danger stage-editor-btn"
          disabled={busy || !canDelete}
          title={!canDelete ? 'A dataset needs at least one stage' : undefined}
          onClick={onDelete}
        >
          Delete
        </button>
      )}
    </div>
  )
}

/** One unsaved stage row. */
function NewStageRow({ draft, busy, canRemove, onChange, onRemove }: NewStageRowProps) {
  return (
    <div className="stage-editor-row stage-editor-row-new">
      <span className="stage-editor-index">+</span>
      <StageFields label="New stage" draft={draft} disabled={busy} isNew onChange={onChange} />
      <button
        type="button"
        className="btn btn-danger stage-editor-btn"
        disabled={busy || !canRemove}
        title={!canRemove ? 'A dataset needs at least one stage' : undefined}
        onClick={onRemove}
      >
        Delete
      </button>
    </div>
  )
}

/** The confirmation panel shown while choosing what happens to a stage's items. */
function DeletePanel({
  prompt,
  config,
  action,
  targetStageId,
  targets,
  busy,
  onActionChange,
  onTargetChange,
  onCancel,
  onConfirm,
}: DeletePanelProps) {
  const hasLearningItems = prompt.learning > 0

  return (
    <div className="stage-delete-panel">
      <h3>Delete “{prompt.stageName}”</h3>
      {hasLearningItems ? (
        <>
          <p>
            {prompt.learning} card{prompt.learning === 1 ? '' : 's'} are in this stage ({prompt.due}{' '}
            due now).
          </p>
          <label className="stage-delete-option">
            <input
              type="radio"
              name="stage-removal"
              checked={action === 'move'}
              disabled={targets.length === 0}
              onChange={() => onActionChange('move')}
            />
            Move them to
            <select
              className="stage-input"
              value={targetStageId}
              disabled={action !== 'move'}
              onChange={event => onTargetChange(event.target.value)}
            >
              {targets.map(stage => (
                <option key={stage.id} value={stage.id}>
                  {stage.name}
                </option>
              ))}
            </select>
          </label>
          <label className="stage-delete-option">
            <input
              type="radio"
              name="stage-removal"
              checked={action === 'burn'}
              onChange={() => onActionChange('burn')}
            />
            Burn them
          </label>
          <label className="stage-delete-option">
            <input
              type="radio"
              name="stage-removal"
              checked={action === 'reset-new'}
              onChange={() => onActionChange('reset-new')}
            />
            Reset them to New
          </label>
        </>
      ) : (
        <p>No cards are currently in this stage.</p>
      )}
      {config.lapse.resetTo === prompt.stageId && (
        <p className="stage-delete-note">
          Missed cards reset to the first remaining stage after this deletion.
        </p>
      )}
      <div className="stage-delete-actions">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={onConfirm}>
          Mark for deletion
        </button>
      </div>
    </div>
  )
}

/** Edit a dataset's SRS stages and submit all changes together. */
export default function SrsStageEditor({ dataset, onClose, onSaved }: SrsStageEditorProps) {
  const [config, setConfig] = useState<ResolvedSrsConfig | null>(null)
  const [drafts, setDrafts] = useState<Record<number, StageDraft>>({})
  const [newStages, setNewStages] = useState<NewStageDraft[]>([])
  const [deletions, setDeletions] = useState<Record<number, SrsStageRemoval>>({})
  const [deletePrompt, setDeletePrompt] = useState<DeletePrompt | null>(null)
  const [removalAction, setRemovalAction] = useState<RemovalAction>('move')
  const [targetStageId, setTargetStageId] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const nextNewKey = useRef(0)

  const clearEditor = useCallback(() => {
    setConfig(null)
    setDrafts({})
    setNewStages([])
    setDeletions({})
    setDeletePrompt(null)
    setError('')
  }, [])

  useEffect(() => {
    clearEditor()
    if (!dataset) {
      return
    }

    let cancelled = false
    store
      .getSrsConfig(dataset)
      .then(next => {
        if (cancelled) {
          return
        }
        setConfig(next)
        setDrafts(draftsFrom(next))
      })
      .catch(cause => {
        if (!cancelled) {
          setError(errorMessage(cause))
        }
      })

    return () => {
      cancelled = true
    }
  }, [dataset, clearEditor])

  const reloadConfig = useCallback(async () => {
    if (!dataset) {
      return
    }
    const next = await store.getSrsConfig(dataset)
    setConfig(next)
    setDrafts(draftsFrom(next))
    setNewStages([])
    setDeletions({})
    setDeletePrompt(null)
  }, [dataset])

  if (!dataset) {
    return null
  }

  const keptExisting = config?.stages.filter(stage => deletions[stage.id] === undefined) ?? []
  const remainingStages = keptExisting.length + newStages.length
  const changesPending = hasChanges(config, drafts, newStages, deletions)
  const deleteTargets =
    config?.stages.filter(stage => stage.id !== deletePrompt?.stageId && !deletions[stage.id]) ?? []

  const updateDraft = (stageId: number, patch: Partial<StageDraft>) => {
    setDrafts(current => ({
      ...current,
      [stageId]: { ...(current[stageId] ?? EMPTY_DRAFT), ...patch },
    }))
  }

  const addNewStage = () => {
    const key = `new-${nextNewKey.current++}`
    setNewStages(current => [...current, { key, draft: { ...EMPTY_DRAFT } }])
  }

  const updateNewStage = (key: string, patch: Partial<StageDraft>) => {
    setNewStages(current =>
      current.map(stage =>
        stage.key === key ? { ...stage, draft: { ...stage.draft, ...patch } } : stage
      )
    )
  }

  const removeNewStage = (key: string) => {
    setNewStages(current => current.filter(stage => stage.key !== key))
  }

  const beginDelete = async (stageId: number, stageName: string) => {
    setBusy(true)
    setError('')
    try {
      const impact = await store.getSrsStageImpact(dataset, stageId)
      const otherStage = config?.stages.find(
        candidate => candidate.id !== stageId && !deletions[candidate.id]
      )
      setDeletePrompt({ stageId, stageName, learning: impact.learning, due: impact.due })
      setRemovalAction(otherStage ? 'move' : 'burn')
      setTargetStageId(otherStage ? String(otherStage.id) : '')
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = () => {
    if (!deletePrompt) {
      return
    }

    const markRemoval = (removal: SrsStageRemoval) => {
      setDeletions(current => ({ ...current, [deletePrompt.stageId]: removal }))
      setDeletePrompt(null)
      setError('')
    }

    if (deletePrompt.learning === 0 || removalAction === 'reset-new') {
      markRemoval({ action: 'reset-new' })
      return
    }
    if (removalAction === 'burn') {
      markRemoval({ action: 'burn' })
      return
    }

    const target = Number(targetStageId)
    if (!targetStageId || !Number.isInteger(target) || target <= 0) {
      setError('Choose a stage to move the cards to')
      return
    }
    markRemoval({ action: 'move', targetStageId: target })
  }

  const undoDelete = (stageId: number) => {
    setDeletions(current => {
      const next = { ...current }
      delete next[stageId]
      return next
    })
  }

  const submitChanges = async () => {
    if (!config) {
      return
    }

    const draftsToValidate = [
      ...keptExisting.map(stage => drafts[stage.id]).filter(isStageDraft),
      ...newStages.map(stage => stage.draft),
    ]
    for (const draft of draftsToValidate) {
      const message = validateDraft(draft)
      if (message) {
        setError(message)
        return
      }
    }
    if (remainingStages === 0) {
      setError('A dataset needs at least one stage')
      return
    }

    setBusy(true)
    setError('')
    try {
      // Additions go first so deleting every old stage can still leave one behind.
      for (const stage of newStages) {
        await store.addSrsStage(dataset, {
          name: stage.draft.name,
          interval: stage.draft.interval,
          color: stage.draft.color || undefined,
        })
      }

      for (const stage of keptExisting) {
        const draft = drafts[stage.id]
        if (!draft || sameDraft(stage, draft)) {
          continue
        }
        await store.updateSrsStage(dataset, stage.id, {
          name: draft.name,
          interval: draft.interval,
          color: draft.color || null,
        })
      }

      for (const [stageId, removal] of Object.entries(deletions)) {
        await store.deleteSrsStage(dataset, Number(stageId), { removal })
      }

      await reloadConfig()
      onSaved()
    } catch (cause) {
      setError(errorMessage(cause))
      await reloadConfig().catch(() => undefined)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal stage-editor"
        role="dialog"
        aria-modal="true"
        aria-label="Edit SRS stages"
        aria-busy={busy}
        onClick={event => event.stopPropagation()}
      >
        <div className="modal-head">
          <h2 className="modal-title">Edit SRS stages</h2>
          <button className="modal-close" aria-label="Close stage editor" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="modal-section">
          {error && <p className="stage-editor-error">{error}</p>}
          {config ? (
            <>
              <div className="stage-editor-list">
                {config.stages.map(stage => {
                  const pending = deletions[stage.id] !== undefined
                  return (
                    <ExistingStageRow
                      key={stage.id}
                      stage={stage}
                      draft={drafts[stage.id] ?? EMPTY_DRAFT}
                      busy={busy}
                      pending={pending}
                      canDelete={remainingStages > 1}
                      onChange={patch => updateDraft(stage.id, patch)}
                      onDelete={() => beginDelete(stage.id, stage.name)}
                      onUndo={() => undoDelete(stage.id)}
                    />
                  )
                })}

                {newStages.map(stage => (
                  <NewStageRow
                    key={stage.key}
                    draft={stage.draft}
                    busy={busy}
                    canRemove={remainingStages > 1}
                    onChange={patch => updateNewStage(stage.key, patch)}
                    onRemove={() => removeNewStage(stage.key)}
                  />
                ))}
              </div>

              {deletePrompt && (
                <DeletePanel
                  prompt={deletePrompt}
                  config={config}
                  action={removalAction}
                  targetStageId={targetStageId}
                  targets={deleteTargets}
                  busy={busy}
                  onActionChange={setRemovalAction}
                  onTargetChange={setTargetStageId}
                  onCancel={() => setDeletePrompt(null)}
                  onConfirm={confirmDelete}
                />
              )}

              <div className="stage-editor-add">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={addNewStage}
                >
                  Add stage
                </button>
              </div>

              <div className="stage-editor-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={onClose}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !changesPending}
                  onClick={submitChanges}
                >
                  Submit changes
                </button>
              </div>
            </>
          ) : (
            !error && <p className="stage-editor-loading">Loading…</p>
          )}
        </div>
      </div>
    </div>
  )
}
