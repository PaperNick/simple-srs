import { useEffect } from 'react'
import type { Card } from '@shared/types'
import { resolveAssetUrl } from './url'

/** Unified audio access: each item carries its own `audio` path. */
let audioElement: HTMLAudioElement | null = null

/** Return the audio source URL for an item, or null when it has none. */
export function itemAudioSrc(item: Card | null): string | null {
  if (!item) {
    return null
  }
  return resolveAssetUrl(item.audio)
}

/** Play an already-resolved source through the shared <audio> element. */
function playSource(source: string | null): boolean {
  if (!source) {
    return false
  }

  if (!audioElement) {
    audioElement = new Audio()
    audioElement.preload = 'auto'
    audioElement.style.display = 'none'
    document.body.appendChild(audioElement)
  }

  audioElement.src = source
  void audioElement.play().catch(() => {})
  return true
}

/**
 * Try to play an item's audio, returning whether playback was started. A single
 * hidden <audio> element is reused so the browser actually loads the file.
 */
export function playItemAudio(item: Card | null): boolean {
  return playSource(itemAudioSrc(item))
}

/** Play an item's audio whenever `enabled` flips true (used for auto-play). */
export function useAutoplay(item: Card | null, enabled: boolean): void {
  // Depend on the resolved URL so rebuilt card objects do not replay audio.
  const source = itemAudioSrc(item)

  useEffect(() => {
    if (enabled && source) {
      playSource(source)
    }
  }, [enabled, source])
}
