import type { IconifyIcon } from '@iconify/vue'

export interface Tree {
  key: string
  id?: string
  type: string
  label: string
  icon: IconifyIcon
  canAdd?: boolean
  children: Tree[]
}

interface Row {
  item: Tree
  depth: number
  parent?: Tree
}

export function findPath(items: Tree[], id: string): Tree[] | undefined {
  for (const item of items) {
    if (item.id === id) return [item]
    if (!item.children.length) continue
    const path = findPath(item.children, id)
    if (path) return [item, ...path]
  }
  return undefined
}

export function matchesQuery(item: Tree, needle: string) {
  return item.label.toLowerCase().includes(needle)
}

// A matching group includes its entire subtree. Keep ancestors of individual hits.
export function visibleRows(roots: Tree[], query: string, collapsed: ReadonlySet<string>) {
  const needle = query.trim().toLowerCase()
  function visit(item: Tree, depth: number, include: boolean, parent?: Tree): Row[] {
    const match = include || matchesQuery(item, needle)
    const children = item.children.flatMap((child) => visit(child, depth + 1, match, item))
    if (!match && !children.length) return []
    const row = { item, depth, parent }
    return collapsed.has(item.key) ? [row] : [row, ...children]
  }
  return roots.flatMap((root) => visit(root, 0, !needle))
}
