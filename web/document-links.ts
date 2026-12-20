// Only the opaque, stable catalog identifier belongs in a copyable address.
// Authentication is handled separately by startSession; links never grant access.
export function incomingDocument(): string | null {
  const ids = new URL(location.href).searchParams.getAll('doc')
  return ids.length === 0 ? null : ids.length === 1 && /^[0-9a-f]{32}$/.test(ids[0]) ? ids[0] : ''
}

export function showDocumentInAddress(id?: string) {
  const url = new URL(location.href)
  const ids = url.searchParams.getAll('doc')
  if (id ? ids.length === 1 && ids[0] === id : !ids.length) return
  if (id) url.searchParams.set('doc', id)
  else url.searchParams.delete('doc')
  // Switching a workspace tab should not trap the browser Back button.
  history.replaceState(history.state, '', url)
}
