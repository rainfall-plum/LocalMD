// Keep original offsets so switching to a managed copy changes only the URL.
// Skip fenced/indented code and inline code spans, which often contain examples.
type ImageTarget = { path: string; start: number; end: number }
const labelKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()
export function imageTargets(source: string) {
  const targets: ImageTarget[] = []
  const definitions = new Map<string, ImageTarget>()
  const references = new Set<string>()
  let fence = ''
  let offset = 0
  for (const original of source.split('\n')) {
    const start = offset
    offset += original.length + 1
    const marker = original.match(/^ {0,3}(`{3,}|~{3,})/)
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !original.slice(marker[0].length).trim()) fence = ''
      continue
    }
    if (marker) { fence = marker[1]; continue }
    if (/^(?: {4}|\t)/.test(original)) continue
    const line = original.replace(/(`+).*?\1/g, value => ' '.repeat(value.length))
    const def = line.match(/^ {0,3}\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))/)
    if (def) {
      const path = def[2] ?? def[3]
      const position = start + def[0].lastIndexOf(path)
      const key = labelKey(def[1])
      if (!definitions.has(key)) definitions.set(key, { path, start: position, end: position + path.length })
      continue
    }
    for (const match of line.matchAll(/(?<!\\)!\[([^\]]*)\](?:\(\s*(?:<([^>]+)>|((?:[^()\s]|\([^()]*\))+))(?:\s+["'][^\n]*?["'])?\s*\)|\[([^\]]*)\])?/g)) {
      const path = match[2] ?? match[3]
      if (!path) { references.add(labelKey(match[4] || match[1])); continue }
      const at = match[0].indexOf(path, match[1].length + 4)
      const position = start + match.index + at
      if (at >= 0) targets.push({ path, start: position, end: position + path.length })
    }
  }
  for (const key of references) {
    const target = definitions.get(key)
    if (target) targets.push(target)
  }
  return targets.sort((a, b) => b.start - a.start)
}

export function replaceImage(source: string, path: string, next: string) {
  for (const target of imageTargets(source)) {
    if (target.path === path) source = source.slice(0, target.start) + next + source.slice(target.end)
  }
  return source
}