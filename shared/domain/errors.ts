/**
 * Error for a requested entity that does not exist.
 *
 * Storage adapters and the service throw this instead of relying on message
 * text, so callers can map it to a 404 without string matching.
 */
export class NotFoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NotFoundError'
  }
}
