// Preferences only; document text, leases, file contents and drafts are never stored here.
const prefix = 'localmd.ui.'
export function readPref<T>(key: string, fallback: T, accept: (v: unknown) => boolean): T {
  try { const raw = localStorage.getItem(prefix + key); if (raw !== null) { const value: unknown = JSON.parse(raw); if (accept(value)) return value as T } } catch { /* User may block storage. */ }
  return fallback
}
export function writePref(key: string, value: unknown): void { tryWritePref(key,value) }
export function tryWritePref(key: string, value: unknown): boolean {
  try { localStorage.setItem(prefix + key, JSON.stringify(value)); return true } catch { return false }
}
export const asBool = (v: unknown) => typeof v === 'boolean'
export type ToolbarMode = 'compact' | 'full' | 'hidden'
export const asToolbar = (v: unknown) => v === 'compact' || v === 'full' || v === 'hidden'

export type ImageAlignment = 'left' | 'center' | 'right'
export const asImageAlignment = (v:unknown) => v==='left'||v==='center'||v==='right'
export function readWritingPreferences(){
  return {highlight:readPref('highlightLine',false,asBool),align:readPref<ImageAlignment>('imageAlign','left',asImageAlignment)}
}
