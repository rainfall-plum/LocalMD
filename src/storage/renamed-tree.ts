import type { TreeOrder } from '../contracts.js'

// Qualified paths use the same rootId/relative/path format as web/treeOrder.
// Only directories inspected by the existing file-operation checks participate.
export type RenamedTree = ReadonlyMap<string, string>

export function renameTreeOrder(order: TreeOrder, paths: RenamedTree): TreeOrder {
  let next = order
  const assign = (key: string, value?: string[]) => {
    if (value === order[key]) return
    if (next === order) next = { ...order }
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  const parents = new Map<string, { rename: Map<string,string>; stale: Set<string> }>()
  for (const [oldPath,newPath] of paths) {
    const parent = oldPath.slice(0,oldPath.lastIndexOf('/'))
    let rows = parents.get(parent)
    if (!rows) parents.set(parent, rows = {rename:new Map(),stale:new Set()})
    rows.rename.set('d:'+oldPath,'d:'+newPath)
    rows.stale.add('d:'+newPath)
  }
  // A same-level rename cannot have overlapping source/destination subtrees.
  // Read every source from the original snapshot. The real source wins even
  // if it had an explicitly empty order (or no pinned order at all).
  for (const parent of new Set([...paths.keys(),...parents.keys()])) {
    const oldKey = 'in:'+parent, newKey = 'in:'+(paths.get(parent) ?? parent)
    const children = parents.get(parent)
    let values = order[oldKey]
    if (children && values?.some(id => children.rename.has(id) || children.stale.has(id))) {
      // Remove a stale destination *before* mapping the source: its old slot
      // must not win when it appears earlier in this parent.
      values = values.filter(id => !children.stale.has(id)).map(id => children.rename.get(id) ?? id)
    }
    if (newKey !== oldKey) assign(oldKey,undefined)
    assign(newKey,values)
  }
  return next
}
