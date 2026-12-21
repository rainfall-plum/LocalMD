import { describe, expect, it } from 'vitest'
import { groupOf, itemId, reorder, sorted, type Item } from '../web/treeOrder'

const root = { key: 'notes', depth: 0 }
const folder = { key: 'notes/项目', depth: 1 }
const child = { key: 'notes/项目/子目录', depth: 2 }
const file = { key: 'a', depth: 1, file: { rootId: 'notes', path: 'A.md' } }
const nested = { key: 'b', depth: 2, file: { rootId: 'notes', path: '项目\\B.md' } }
const rows: Item[] = [root, folder, child, nested, file]

describe('manual sidebar order', () => {
  it('moves a folder as one sibling and keeps its own order', () => {
    const order = reorder(rows, itemId(nested), itemId(child), false, {})!
    const next = reorder(rows, itemId(folder), itemId(file), true, order)!
    expect(sorted([folder, file], next)).toEqual([file, folder])
    expect(sorted([child, nested], next)).toEqual([nested, child])
    expect(order[groupOf(folder)]).toBeUndefined()
  })
  it('rejects cross-parent, missing, self and unchanged moves', () => {
    for (const [a,b] of [[file, nested],[child, root],[folder, folder],[folder, file]]) {
      expect(reorder(rows, itemId(a), itemId(b), false, {})).toBeUndefined()
    }
    expect(reorder(rows, 'missing', itemId(root), false, {})).toBeUndefined()
    expect(reorder(rows, itemId(file), 'missing', true, {})).toBeUndefined()
  })
  it('keeps unseen siblings in natural order and ignores deleted items', () => {
    const extra = { ...file, key: 'extra' }
    const items = sorted([folder, file, extra], { 'in:notes': ['f:missing', itemId(extra)] })
    expect(items).toEqual([extra, folder, file])
  })
  it('orders roots without changing nested groups', () => {
    const other = { key: 'docs', depth: 0 }
    const order = reorder([...rows, other], itemId(other), itemId(root), false, {})!
    expect(sorted([root, other], order)).toEqual([other, root])
    expect(sorted([folder, file], order)).toEqual([folder, file])
  })
})
