import type { DatasetConfig, DatasetItem } from '../types'

/**
 * Source of dataset metadata and deck items.
 *
 * The service layer depends only on this port; an implementation decides where
 * the registry and deck files are read from.
 */
export interface DatasetSource {
  list(): Promise<DatasetConfig[]>
  items(dataset: DatasetConfig): Promise<DatasetItem[]>
}
