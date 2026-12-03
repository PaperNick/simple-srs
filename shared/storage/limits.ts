/** Validate and return the burned stage as a positive integer. */
export function burnedStageLimit(stage: number): number {
  if (!Number.isInteger(stage) || stage < 1) {
    throw new RangeError(`burnedStage must be a positive integer, got ${stage}`)
  }
  return stage
}

/** Clamp negative or non-finite query limits to zero. */
export function normalizeLimit(limit: number): number {
  return Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 0
}

/** Clamp negative or non-finite offsets to zero. */
export function normalizeOffset(offset: number | undefined): number {
  if (offset === undefined || !Number.isFinite(offset)) {
    return 0
  }
  return Math.max(0, Math.trunc(offset))
}

/** Return a usable keyset cursor id, or undefined when absent/invalid. */
export function normalizeAfterId(afterId: number | undefined | null): number | undefined {
  if (afterId === undefined || afterId === null || !Number.isFinite(afterId)) {
    return undefined
  }
  return afterId
}
