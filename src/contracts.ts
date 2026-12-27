// Browser and owner server share the same wire types. Only import types in the browser.
export type DraftKind = 'draft' | 'recovery'
export type DraftWrite = { text:string; baseText:string; baseRev:string; editSeq:number; kind?:DraftKind }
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
// UTF-16 column and excerpt-relative offset identify the actual regex/whole-word match.
export type Hit = {docId:string; line:number; excerpt:string; match:string; column?:number; excerptOffset?:number}
export type FileAction = 'create'|'folder'|'copy'|'move'|'rename'|'trash'|'reveal'|'restore'
// Proof for renaming a single open document without giving up its exact lease.
export type ActiveRenameProof = {
  token:string; epoch:number; tabId:string; baseRev:string; branch:string; editSeq:number; dirty:boolean
}
