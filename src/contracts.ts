// Browser and owner server share the same wire types. Only import types in the browser.
export type DraftResult = {
  saved: boolean
  status: 'updated' | 'unchanged' | 'stale' | 'conflict'
  editSeq: number
  updatedAt: number
}
export type TreeOrder = Record<string,string[]>
export type LibraryPrefs = {
  order: TreeOrder
  pinned: TreeOrder | null
  pinnedAt: number
  favorites: string[]
  tabs: string[]
  revision: number
}
export type Hit = {docId:string; line:number; excerpt:string; match:string}
export type FileAction = 'create'|'folder'|'copy'|'move'|'rename'|'trash'|'reveal'|'restore'
