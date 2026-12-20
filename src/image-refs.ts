// Keep original offsets so switching to a managed copy changes only the URL.
// Skip fenced/indented code and inline code spans, which often contain examples.
type ImageTarget = { path: string; start: number; end: number }
const labelKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()
// A plain Markdown destination can contain balanced nested parentheses.  Track
// its original span separately from the decoded path used for blob lookup.
function inlineTarget(line: string, open: number): (ImageTarget & { after: number }) | undefined {
  let i = open + 1
  while (i < line.length && /\s/.test(line[i])) i++
  const angle = line[i] === '<'
  if (angle) i++
  const start = i
  let depth = 0
  for (; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\\' && i + 1 < line.length && /[()<>\\]/.test(line[i+1])) { i++; continue }
    if (angle) { if (ch === '>') break; if (ch === '<') return }
    else if (/\s/.test(ch)) break
    else if (ch === '(') depth++
    else if (ch === ')') { if (!depth) break; depth-- }
  }
  if (i === start || depth || (angle && line[i] !== '>')) return
  const end = i
  if (angle) i++
  const suffix = i
  while (i < line.length && /\s/.test(line[i])) i++
  if (i > suffix && /["'(]/.test(line[i] || '')) {
    const close = line[i] === '(' ? ')' : line[i]
    for (i++; i < line.length && line[i] !== close; i++) if (line[i] === '\\' && i+1 < line.length) i++
    if (line[i++] !== close) return
    while (i < line.length && /\s/.test(line[i])) i++
  }
  if (line[i] !== ')') return
  return { path: line.slice(start,end).replace(/\\([()<>\\])/g,'$1'), start, end, after: i+1 }
}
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
    const image = /(?<!\\)!\[([^\]]*)\]/g
    let match: RegExpExecArray | null
    while ((match = image.exec(line))) {
      const at = image.lastIndex
      if (line[at] === '(') {
        const target = inlineTarget(line, at)
        if (target) {
          targets.push({ path: target.path, start: start+target.start, end: start+target.end })
          image.lastIndex = target.after
        }
      } else {
        const ref = line[at] === '[' ? /^\[([^\]]*)\]/.exec(line.slice(at)) : null
        references.add(labelKey(ref?.[1] || match[1]))
        if (ref) image.lastIndex += ref[0].length
      }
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