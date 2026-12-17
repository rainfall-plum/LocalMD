// Preferences only; document text, leases, file contents and drafts are never stored here.
const prefix = 'localmd.ui.'
export function readPref<T>(key: string, fallback: T, accept: (v: unknown) => boolean): T {
  try { const raw = localStorage.getItem(prefix + key); if (raw !== null) { const value: unknown = JSON.parse(raw); if (accept(value)) return value as T } } catch { /* User may block storage. */ }
  return fallback
}
export function writePref(key: string, value: unknown) {
  try { localStorage.setItem(prefix + key, JSON.stringify(value)) } catch { /* Preferences remain effective for this session. */ }
}
export const asBool = (v: unknown) => typeof v === 'boolean'
export type ToolbarMode = 'compact' | 'full' | 'hidden'
export const asToolbar = (v: unknown) => v === 'compact' || v === 'full' || v === 'hidden'
