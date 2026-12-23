import type { FileAction } from '../src/contracts'

export type View = { action: FileAction | 'search'; root?: string; path?: string; folder?: boolean; expectedDocId?: string }
export function tools(view: View) {
  window.dispatchEvent(new CustomEvent('localmd:tools', { detail: view }))
}
