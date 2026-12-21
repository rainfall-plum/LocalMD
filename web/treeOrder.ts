import { readPref } from './navPrefs'

export type Order = Record<string, string[]>
export type Item = { key: string; depth: number; file?: { rootId: string; path: string } }
export const orderKey = 'treeOrder.v1'

export const pinnedKey = 'treeOrder.pinned.v1'

function validOrder(value: unknown) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.values(value).every(group => Array.isArray(group) && group.every(id => typeof id === 'string'))
}

export function readOrder(): Order {
  return readPref<Order>(orderKey, {}, validOrder)
}

export function readPinned(): Order | null {
  return readPref<Order | null>(pinnedKey, null, validOrder)
}

// Separate namespaces even when a user-provided root ID matches a document ID.
export const itemId = (row: Item) => (row.file ? 'f:' : 'd:') + row.key
export function groupOf(row: Item) {
  if (!row.depth) return 'roots'
  const path = row.file ? row.file.rootId + '/' + row.file.path.replaceAll('\\', '/') : row.key
  return 'in:' + path.slice(0, path.lastIndexOf('/'))
}

// Start from natural order so new siblings follow the manually ordered items.
export function sorted<T extends Item>(rows: T[], order: Order) {
  const ids = rows.length && order[groupOf(rows[0])]
  if (!ids) return rows
  const rank = new Map(ids.map((id, i) => [id, i]))
  return rows.sort((a, b) => (rank.get(itemId(a)) ?? ids.length) - (rank.get(itemId(b)) ?? ids.length))
}

export function reorder(rows: Item[], from: string, to: string, after: boolean, order: Order) {
  const target = rows.find(row => itemId(row) === to)
  if (!target || from === to) return
  const group = groupOf(target)
  const ids = rows.filter(row => groupOf(row) === group).map(itemId)
  const index = ids.indexOf(from)
  if (index < 0) return
  ids.splice(index, 1)
  const dest = ids.indexOf(to) + Number(after)
  if (index === dest) return
  ids.splice(dest, 0, from)
  return { ...order, [group]: ids }
}
