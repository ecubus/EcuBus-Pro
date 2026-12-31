import type { DataSet } from 'src/preload/data'
import { v4 } from 'uuid'

/** Repair old projects before the grid or an external window can assign its own IDs. */
export function normalizeCanRowIds(panels: DataSet['ia']) {
  for (const panel of Object.values(panels ?? {})) {
    if (panel?.type !== 'can' || !Array.isArray(panel.action)) continue
    const seen = new Set<string>()
    for (const row of panel.action) {
      if (typeof row.uuid !== 'string' || !row.uuid.trim() || seen.has(row.uuid)) {
        row.uuid = v4()
      }
      seen.add(row.uuid)
    }
  }
}
