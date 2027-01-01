import type { Catalog, Entry } from './api'
import { groupOf, sortTreeRows, compareTreeNames as compare, type Order } from './treeOrder'

export type Tree = { key: string; label: string; online: boolean; children: Map<string, Tree>; docs: Entry[] }
export type Row = { depth: number; key: string } & ({ file: Entry } | { dir: Tree; expanded: boolean })

export function buildTree({ roots, docs, folders }: Catalog) {
  const trees = new Map<string, Tree>()
  for (const root of roots) trees.set(root.id, { key: root.id, label: root.id, online: root.online, children: new Map(), docs: [] })
  function ensure(rootId:string, parts:string[]) {
    let dir = trees.get(rootId)
    if (!dir) return
    for (const label of parts) {
      if (!dir.children.has(label)) dir.children.set(label, { key: dir.key + '/' + label, label, online: true, children: new Map(), docs: [] })
      dir = dir.children.get(label)!
    }
    return dir
  }
  for (const folder of folders ?? []) ensure(folder.rootId,folder.path.split('/'))
  for (const file of docs) ensure(file.rootId,file.path.split(/[\\/]/).slice(0,-1))?.docs.push(file)
  return trees
}

export function folderKeys(tree: Tree, into = new Set<string>()) {
  into.add(tree.key)
  for (const child of tree.children.values()) folderKeys(child, into)
  return into
}
export function rowsOf(trees: Map<string, Tree>, opened: Set<string>, order: Order) {
  const result: Row[] = []
  function visit(rows: Row[]) {
    for (const row of sortTreeRows(rows, order)) {
      result.push(row)
      if (!('dir' in row) || !row.expanded) continue
      visit(childrenRows(row.dir, row.depth + 1, opened))
    }
  }
  visit(Array.from(trees.values(), tree => folderRow(tree, 0, opened)))
  return result
}

function folderRow(dir: Tree, depth: number, opened: ReadonlySet<string>): Row {
  return { key: dir.key, dir, depth, expanded: opened.has(dir.key) }
}
function childrenRows(dir: Tree, depth: number, opened: ReadonlySet<string>): Row[] {
  const folders = [...dir.children.values()].sort((a,b)=>compare(a.label,b.label))
  const files = [...dir.docs].sort((a,b)=>compare(a.path,b.path))
  return [...folders.map(child=>folderRow(child,depth,opened)),...files.map(file=>({key:file.docId,file,depth}))]
}

// A directory sort/pin only needs that directory's immediate siblings. The
// complete-tree pin action deliberately still visits all collapsed groups.
export function siblingsOf(trees: Map<string, Tree>, key: string, order: Order): Row[] {
  const parts=key.split('/')
  let dir=trees.get(parts[0])
  for (const part of parts.slice(1)) dir=dir?.children.get(part)
  if (!dir || dir.key!==key) return []
  const expanded=new Set(Array.from(dir.children.values(),child=>child.key))
  return sortTreeRows(childrenRows(dir,parts.length,expanded),order)
    .filter(row=>groupOf(row)==='in:'+key&&!('file' in row&&row.file.generatedIndex))
}
