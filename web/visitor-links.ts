import type { SharedEntry } from './visitor-data'

/** Resolve only names already authorized in the current guest catalog. A
 * Markdown link is never a filesystem or network request. The reader's
 * ordinary document fetch still checks the latest publication policy. */
export function resolveSharedLink(source: SharedEntry, href: string, docs: readonly SharedEntry[]) {
  if (!href || href.length > 32767) return
  const hash = href.indexOf('#')
  const raw = hash < 0 ? href : href.slice(0, hash)
  let target: string
  try { target = decodeURIComponent(raw) } catch { return }
  if (!/\.(?:md|markdown)$/i.test(target) || target.startsWith('/') || /[\\:?\x00-\x1f]/.test(target)) return
  const parts = source.path.split('/').slice(0, -1)
  for (const part of target.split('/')) {
    if (!part) return
    if (part === '..') { if (!parts.length) return; parts.pop() }
    else if (part !== '.') parts.push(part)
  }
  const entry = docs.find(d => d.rootId === source.rootId && d.path === parts.join('/'))
  if (entry) return { entry, anchor: hash >= 0 && hash < href.length - 1 ? href.slice(hash) : undefined }
}
