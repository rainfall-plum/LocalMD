// Shared by the app, the sandboxed editor and its textarea fallback.
// Never treat a different chord as a request to overwrite the Markdown file.
export function isSaveShortcut(e: KeyboardEvent): boolean {
  return e.ctrlKey !== e.metaKey && !e.altKey && !e.shiftKey &&
    e.key.toLowerCase() === 's' && !e.getModifierState('AltGraph')
}
