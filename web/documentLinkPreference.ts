// Only stores the browser's address-display preference, never an identifier or a file path.
export const DOCUMENT_LINK_PREFERENCE_KEY = 'localmd.documentLinks'
let volatileOverride: boolean|null|undefined

export function documentLinkOverride(): boolean|null {
  if (volatileOverride !== undefined) return volatileOverride
  try {
    const stored=window.localStorage.getItem(DOCUMENT_LINK_PREFERENCE_KEY)
    return stored==='true'?true:stored==='false'?false:null
  } catch { return null }
}

export function setDocumentLinksPreference(value: boolean|null): boolean {
  try {
    if (value===null) window.localStorage.removeItem(DOCUMENT_LINK_PREFERENCE_KEY)
    else window.localStorage.setItem(DOCUMENT_LINK_PREFERENCE_KEY,String(value))
    volatileOverride=undefined
    return true
  } catch {
    // Keep the current tab functional when browser storage is disabled or full.
    volatileOverride=value
    return false
  }
}
