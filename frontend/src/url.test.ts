import { describe, expect, it } from 'vitest'
import { resolveAssetUrl } from './url'

describe('resolveAssetUrl', () => {
  it('returns null for a missing path', () => {
    expect(resolveAssetUrl(null)).toBeNull()
    expect(resolveAssetUrl('')).toBeNull()
  })

  it('keeps absolute URLs unchanged', () => {
    expect(resolveAssetUrl('https://example.com/a.mp3', '/simple-srs/')).toBe(
      'https://example.com/a.mp3'
    )
    expect(resolveAssetUrl('//cdn.example.com/a.mp3', '/simple-srs/')).toBe(
      '//cdn.example.com/a.mp3'
    )
    expect(resolveAssetUrl('data:audio/mp3;base64,abc', '/simple-srs/')).toBe(
      'data:audio/mp3;base64,abc'
    )
  })

  it('keeps root-relative paths unchanged when the base is /', () => {
    expect(resolveAssetUrl('/static/audio/a.mp3', '/')).toBe('/static/audio/a.mp3')
  })

  it('prefixes root-relative paths with a project-site base', () => {
    expect(resolveAssetUrl('/static/audio/a.mp3', '/simple-srs/')).toBe(
      '/simple-srs/static/audio/a.mp3'
    )
  })

  it('prefixes relative paths with the base', () => {
    expect(resolveAssetUrl('static/audio/a.mp3', '/simple-srs/')).toBe(
      '/simple-srs/static/audio/a.mp3'
    )
  })

  it('normalizes a base without a trailing slash', () => {
    expect(resolveAssetUrl('/static/audio/a.mp3', '/simple-srs')).toBe(
      '/simple-srs/static/audio/a.mp3'
    )
  })
})
