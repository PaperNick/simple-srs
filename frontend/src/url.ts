/** Absolute URLs (scheme or protocol-relative). */
const ABSOLUTE_URL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

/** App base path (e.g. `/simple-srs/`). */
export const APP_BASE_URL = import.meta.env?.BASE_URL ?? '/'

/** Whether `value` is already an absolute URL. */
export function isAbsoluteUrl(value: string): boolean {
  return ABSOLUTE_URL.test(value)
}

/** Join a base path and a relative path with exactly one slash. */
export function joinBaseUrl(base: string, relative: string): string {
  const prefix = base.endsWith('/') ? base : `${base}/`
  return `${prefix}${relative.replace(/^\/+/, '')}`
}

/** Resolve an app-relative asset path against the base; absolute URLs pass through. */
export function resolveAssetUrl(
  url: string | null | undefined,
  base = APP_BASE_URL
): string | null {
  if (!url) {
    return null
  }
  if (isAbsoluteUrl(url)) {
    return url
  }
  return joinBaseUrl(base, url)
}
