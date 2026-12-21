import type { FileAction } from '../src/contracts'

export type View = { action: FileAction | 'search' | 'home' | 'manage'; root?: string; path?: string; folder?: boolean }
export function tools(view: View = { action: 'home' }) {
  window.dispatchEvent(new CustomEvent('localmd:tools', { detail: view }))
}
