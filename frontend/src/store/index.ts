import { createStore } from '@storage-adapter'
import type { Store } from '@shared/store'

/** UI store singleton; the build-time alias selects the HTTP or local adapter. */
export const store: Store = createStore()

export type { Store }
