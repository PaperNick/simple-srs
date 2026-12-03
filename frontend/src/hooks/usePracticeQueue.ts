import { useCallback, useEffect, useRef, useState } from 'react'
import { store } from '../store'
import { shuffle } from '../shuffle'
import type { Card } from '@shared/types'

/** Cards fetched per request; also bounds the in-memory queue. */
const PAGE_SIZE = 200
/** Fetch the next page once this many cards remain. */
const PREFETCH_THRESHOLD = 20

export interface PracticeQueue {
  current: Card | null
  startedAt: number
  advance: () => Promise<boolean>
  requeue: (card: Card, offset: number) => void
}

/**
 * Owns the endless-practice queue: it loads cards by keyset, appends them in
 * shuffled order, recycles missed cards, and wraps to the first page so the
 * session never runs out.
 */
export function usePracticeQueue(dataset: string, onStop: () => void): PracticeQueue {
  const sequenceRef = useRef<Card[]>([])
  const positionRef = useRef(0)
  const nextAfterIdRef = useRef<number | undefined>(undefined)
  const hasMoreRef = useRef(true)
  const loadingRef = useRef<Promise<Card[]> | null>(null)
  const requestIdRef = useRef(0)
  const sessionRef = useRef(0)
  const [current, setCurrent] = useState<Card | null>(null)
  const [startedAt, setStartedAt] = useState(0)

  const fetchPage = useCallback(
    async (afterId: number | undefined, session: number): Promise<Card[]> => {
      const { items } = await store.getPracticeItems(dataset, { afterId, limit: PAGE_SIZE })
      if (sessionRef.current !== session) {
        return []
      }
      nextAfterIdRef.current = items.length ? items[items.length - 1].id : afterId
      hasMoreRef.current = items.length === PAGE_SIZE
      return items
    },
    [dataset]
  )

  const appendPage = useCallback(
    (afterId: number | undefined, session: number): Promise<Card[]> => {
      // Keep one page request in flight so the keyset cursor stays ordered.
      if (loadingRef.current) {
        return loadingRef.current
      }

      const requestId = ++requestIdRef.current
      const request = fetchPage(afterId, session)
        .then(items => {
          if (sessionRef.current === session) {
            sequenceRef.current.push(...shuffle(items))
          }
          return items
        })
        .finally(() => {
          if (requestIdRef.current === requestId) {
            loadingRef.current = null
          }
        })

      loadingRef.current = request
      return request
    },
    [fetchPage]
  )

  /** Load enough cards for the next position, wrapping at the end. */
  const loadMore = useCallback(
    async (session: number): Promise<boolean> => {
      // Finish any prefetch before reading the cursor again.
      if (loadingRef.current) {
        await loadingRef.current.catch(() => [])
        if (sessionRef.current !== session) {
          return false
        }
        if (sequenceRef.current.length > positionRef.current + 1) {
          return true
        }
      }

      if (hasMoreRef.current) {
        const items = await appendPage(nextAfterIdRef.current, session)
        if (sessionRef.current !== session) {
          return false
        }
        if (items.length > 0) {
          return true
        }
      }

      // The keyset cursor is exhausted; restart it for endless practice.
      nextAfterIdRef.current = undefined
      hasMoreRef.current = true
      const items = await appendPage(undefined, session)
      return sessionRef.current === session && items.length > 0
    },
    [appendPage]
  )

  const advance = useCallback(async (): Promise<boolean> => {
    const session = sessionRef.current
    let next = positionRef.current + 1

    while (next >= sequenceRef.current.length) {
      let loaded = false
      try {
        loaded = await loadMore(session)
      } catch {
        if (sessionRef.current === session) {
          onStop()
        }
        return false
      }
      if (sessionRef.current !== session) {
        return false
      }
      if (!loaded) {
        return false
      }
      next = positionRef.current + 1
    }

    positionRef.current = next
    // Drop consumed cards so a long session keeps a bounded queue.
    if (positionRef.current > PAGE_SIZE) {
      sequenceRef.current = sequenceRef.current.slice(positionRef.current)
      positionRef.current = 0
    }

    setCurrent(sequenceRef.current[positionRef.current])

    if (
      hasMoreRef.current &&
      sequenceRef.current.length - positionRef.current <= PREFETCH_THRESHOLD
    ) {
      // Failures are retried on demand; prefetching must never stop the session.
      void appendPage(nextAfterIdRef.current, session).catch(() => {})
    }
    return true
  }, [appendPage, loadMore, onStop])

  const requeue = useCallback((card: Card, offset: number) => {
    const insertAt = Math.min(positionRef.current + offset, sequenceRef.current.length)
    sequenceRef.current.splice(insertAt, 0, card)
  }, [])

  useEffect(() => {
    const session = ++sessionRef.current
    let cancelled = false

    sequenceRef.current = []
    positionRef.current = 0
    nextAfterIdRef.current = undefined
    hasMoreRef.current = true
    loadingRef.current = null

    const load = async () => {
      try {
        const items = await fetchPage(undefined, session)
        if (cancelled || sessionRef.current !== session) {
          return
        }
        if (items.length === 0) {
          onStop()
          return
        }

        sequenceRef.current = shuffle(items)
        setCurrent(sequenceRef.current[0])
        setStartedAt(Date.now())
        if (hasMoreRef.current) {
          void appendPage(nextAfterIdRef.current, session).catch(() => {})
        }
      } catch {
        if (!cancelled && sessionRef.current === session) {
          onStop()
        }
      }
    }

    void load()

    return () => {
      cancelled = true
      sessionRef.current += 1
    }
  }, [appendPage, fetchPage, onStop])

  return { current, startedAt, advance, requeue }
}
