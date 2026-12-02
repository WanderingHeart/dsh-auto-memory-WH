/** All DSH Memory services are available in the single supported edition. */
export interface MemoryFeatures {
  reminders: boolean
  autoSummarize: boolean
  autoBackup: boolean
  merge: boolean
  graph: boolean
  importExport: boolean
  migration: boolean
  batch: boolean
}

export const MEMORY_FEATURES: Readonly<MemoryFeatures> = {
  reminders: true,
  autoSummarize: true,
  autoBackup: true,
  merge: true,
  graph: true,
  importExport: true,
  migration: true,
  batch: true,
}
