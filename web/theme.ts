import { useSyncExternalStore } from 'react'

export type ThemePreference = 'system' | 'light' | 'dark'
type ResolvedTheme = Exclude<ThemePreference, 'system'>
const key = 'localmd.theme'
const media = window.matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()
let snapshot: { theme: ThemePreference; resolvedTheme: ResolvedTheme }

function storedTheme(): ThemePreference {
  try {
    const value = window.localStorage.getItem(key)
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch { return 'system' }
}

function apply(theme: ThemePreference) {
  const resolvedTheme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme
  if (snapshot?.theme === theme && snapshot.resolvedTheme === resolvedTheme) return
  snapshot = { theme, resolvedTheme }
  document.documentElement.dataset.theme = resolvedTheme
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', resolvedTheme === 'dark' ? '#262623' : '#f7f6f3')
  for (const listener of listeners) listener()
}

function setTheme(theme: ThemePreference) {
  let saved = true
  try { window.localStorage.setItem(key, theme) } catch { saved = false }
  apply(theme)
  return saved
}

apply(storedTheme())
media.addEventListener('change', () => apply(snapshot.theme))
window.addEventListener('storage', event => {
  if (event.key === key || event.key === null) apply(storedTheme())
})

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useTheme() {
  return { ...useSyncExternalStore(subscribe, () => snapshot), setTheme }
}
