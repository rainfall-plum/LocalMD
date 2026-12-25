// Keep original offsets so switching to a managed copy changes only the URL.
// Skip fenced/indented code and inline code spans, which often contain examples.
type ImageTarget = { path: string; start: number; end: number }
const labelKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()
// Keep source coordinates while matching balanced/escaped brackets (including in alt text).
function bracketPairs(line: string) {
  const pairs = new Map<number,number>(), stack: number[] = []
  for (let i=0; i<line.length; i++) {
    if (line[i] === '\\') { i++; continue }
    if (line[i] === '[') stack.push(i)
    else if (line[i] === ']' && stack.length) pairs.set(stack.pop()!,i)
  }
  return pairs
}
// Markdown backslashes only escape ASCII punctuation, never ordinary letters.
const decodeDestination = (s: string) => s.replace(/\\([!-/:-@[-\x60{-~])/g,'$1')

// RFC-style image fragment for the display preference of one newly pasted
// reference. The physical content-addressed image stays byte-identical. Only
// this exact suffix on the archive naming scheme is presentation metadata;
// ordinary filenames (including encoded #) and all path checks are unchanged.
const pasteScaleSuffix='#localmd-scale=85'
function isManagedReference(path:string){
  if(/^localmd-asset:[0-9a-f]{64}$/.test(path))return true
  if(/[?#\r\n\\]/.test(path)||/^(?:[a-z][\w+.-]*:|\/)/i.test(path))return false
  const entry=path.match(/(?:^|\/)([0-9a-f]{2})\/([0-9a-f]{64})\.(?:png|gif|webp|jpe?g)$/)
  return Boolean(entry&&entry[2].startsWith(entry[1]))
}
export function hasPastedImageScale(path:string){
  return path.endsWith(pasteScaleSuffix)&&isManagedReference(path.slice(0,-pasteScaleSuffix.length))
}
export function withPastedImageScale(path:string){
  return isManagedReference(path)?path+pasteScaleSuffix:path
}
export const imageReadPath = (path: string) =>
  (hasPastedImageScale(path)?path.slice(0,-pasteScaleSuffix.length):path).replace(/%(?![0-9a-f]{2})/gi, '%25')

// The iframe preserves raw editor markup in data-lmd-src: normalize only the
// resource request. Never rewrite the Markdown, the DOM attribute or labels.
export const renderedImageReadPath = (path: string) => imageReadPath(decodeDestination(path))

// Match exact-length backtick runs, including across soft line breaks. Preserve
// every offset/newline so replacement never reserializes surrounding Markdown.
function maskCode(s: string) {
  if (!s.includes('`')) return s
  const runs: {at:number; size:number; next:number}[] = []
  const next = new Map<number,number>()
  for (const m of s.matchAll(/`+/g)) runs.push({at:m.index!,size:m[0].length,next:-1})
  for (let i=runs.length-1;i>=0;i--) {
    const r=runs[i]; r.next=next.get(r.size)??-1; next.set(r.size,i)
  }
  let start=0
  const parts: string[]=[]
  for (let i=0;i<runs.length;i++) {
    const r=runs[i]
    let j=r.at
    while(j>0 && s[j-1]==='\\') j--
    if ((r.at-j)%2 || r.next<0) continue
    const end=runs[r.next].at+r.size
    parts.push(s.slice(start,r.at),s.slice(r.at,end).replace(/[^\r\n]+/g,m=>' '.repeat(m.length)))
    start=end; i=r.next
  }
  return parts.length ? parts.join('')+s.slice(start) : s
}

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
  return { path: decodeDestination(line.slice(start,end)), start, end, after: i+1 }
}
export function imageTargets(source: string) {
  if (!source.includes('![')) return []
  const targets: ImageTarget[] = []
  const definitions = new Map<string, ImageTarget>()
  const references = new Set<string>()
  let fence = ''
  let offset = 0
  const hasTicks=source.includes('`')
  const lines=source.split('\n')
  let paragraphStart=0, paragraphEnd=0, masked: string[]=[]
  const standalone=/^ {0,3}(?:#{1,6}(?:\s|$)|>|[-*+]\s|\d{1,9}[.)]\s|\[[^\]]+\]:|(?:`{3,}|~{3,})|[=-]{2,}\s*$|<)/
  for (let n=0;n<lines.length;n++) {
    const original=lines[n]
    const start = offset
    offset += original.length + 1
    const marker = original.match(/^ {0,3}(`{3,}|~{3,})/)
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !original.slice(marker[0].length).trim()) fence = ''
      continue
    }
    if (marker) { fence = marker[1]; continue }
    if (/^(?: {4}|\t)/.test(original)) continue
    if (!original.trim()) continue
    let line: string
    if (!hasTicks) line=original
    else if (n<paragraphEnd) line=masked[n-paragraphStart]
    else {
      paragraphStart=n
      paragraphEnd=n+1
      // Only join ordinary continuation lines. Never carry a delimiter across
      // a blank line, fenced block, heading, list item, or reference definition.
      if (!standalone.test(original)) {
        while (paragraphEnd<lines.length && lines[paragraphEnd].trim() &&
          !/^(?: {4}|\t)/.test(lines[paragraphEnd]) && !standalone.test(lines[paragraphEnd]))
          paragraphEnd++
      }
      const chunk=lines.slice(n,paragraphEnd)
      masked=chunk.length===1 ? [maskCode(original)] : chunk.some(row=>row.includes('`')) ? maskCode(chunk.join('\n')).split('\n') : chunk
      line=masked[0]
    }
    const def = line.match(/^ {0,3}\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))/)
    if (def) {
      const path = def[2] ?? def[3]
      const position = start + def[0].lastIndexOf(path)
      const key = labelKey(def[1])
      if (!definitions.has(key)) definitions.set(key, { path:decodeDestination(path), start: position, end: position + path.length })
      continue
    }
    if (!line.includes('![')) continue
    const pairs=bracketPairs(line)
    for (let i=0;i<line.length;i++) {
      if (line[i]==='\\') {i++; continue}
      if (line[i]!=='!' || line[i+1]!=='[') continue
      const close=pairs.get(i+1)
      if (close===undefined) continue
      const at=close+1
      if (line[at] === '(') {
        const target = inlineTarget(line, at)
        if (target) {
          targets.push({ path: target.path, start: start+target.start, end: start+target.end })
          i=target.after-1
        }
      } else {
        const refEnd=line[at]==='[' ? pairs.get(at) : undefined
        const id=refEnd===undefined ? '' : original.slice(at+1,refEnd)
        references.add(labelKey(id || original.slice(i+2,close)))
        i=refEnd??close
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
    if (target.path === path) source = source.slice(0, target.start) + (hasPastedImageScale(path)?withPastedImageScale(next):next) + source.slice(target.end)
  }
  return source
}