import { type Entry } from './api'

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Keep the identifying end of longer file names readable without wrapping rows. */
export function FileCaption({ name }: { name: string }) {
  if (name.length <= 8) return <span className="truncate file-caption-short" aria-hidden="true">{name}</span>
  const parts = Array.from(segmenter.segment(name))
  if (parts.length <= 8) return <span className="truncate file-caption-short" aria-hidden="true">{name}</span>
  const split = parts.at(-7)!.index
  return <span className="file-caption" aria-hidden="true"><span className="truncate">{name.slice(0, split)}</span><span className="file-caption-tail">{name.slice(split)}</span></span>
}

type PathNode = { count: number; children: Map<string, PathNode> }
type PathItem = Pick<Entry, 'docId' | 'rootId' | 'path'>
const parentKey = (parents: string[], at: number) => at === 0 ? "\0" + parents[at] : parents[at]

/**
 * Only identical names need a distinguishing context. Walk directory paths from the
 * leaf backwards and omit the suffix shared by all copies: "East/Review" and
 * "West/Review" need East/West, not two instances of "Review".
 */
export function distinctParentLabels(files: readonly PathItem[]): Map<string, string> {
  const groups = new Map<string, { id: string; parents: string[] }[]>()
  for (const file of files) {
    const segments = file.path.split('/')
    const name = segments.pop()!
    const item = { id: file.docId, parents: [file.rootId, ...segments] }
    const group = groups.get(name)
    if (group) group.push(item); else groups.set(name, [item])
  }
  const labels = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const root: PathNode = { count: group.length, children: new Map() }
    for (const { parents } of group) {
      let node = root
      for (let i = parents.length - 1; i >= 0; i--) {
        const part = parentKey(parents, i)
        let child = node.children.get(part)
        if (!child) { child = { count: 0, children: new Map() }; node.children.set(part, child) }
        child.count++
        node = child
      }
    }
    let shared = 0, common = root
    while (common.children.size === 1) {
      const child: PathNode = common.children.values().next().value!
      if (child.count !== group.length) break
      shared++
      common = child
    }
    const used = new Map<string, number>()
    for (const { id, parents } of group) {
      let node = common, start = parents.length - shared - 1
      while (start >= 0) {
        node = node.children.get(parentKey(parents, start))!
        if (node.count === 1) break
        start--
      }
      const contrast = parents.slice(Math.max(0, start), parents.length - shared)
      // If one parent path is itself the common suffix, name its root explicitly.
      const label = (contrast.length ? contrast : parents).join(' / ')
      used.set(label, (used.get(label) ?? 0) + 1)
      labels.set(id, label)
    }
    for (const { id, parents } of group) {
      if ((used.get(labels.get(id)!) ?? 0) > 1) labels.set(id, parents.join(' / '))
    }
  }
  return labels
}



function sharedPrefix(a: readonly string[], b: readonly string[]) {
  let n = 0
  while (n < a.length && n < b.length && a[n] === b[n]) n++
  return n
}

// A narrow row has room for these leading graphemes even if its remaining text is clipped.
function hintKey(hint: string) {
  let prefix = '', left = 5
  for (const {segment} of segmenter.segment(hint)) {
    prefix += segment
    if (--left === 0) break
  }
  return prefix
}
function hintGroups(hints: readonly string[]) {
  const byPreview = new Map<string, number[]>()
  hints.forEach((hint,i) => {
    const key = hintKey(hint), current = byPreview.get(key)
    if (current) current.push(i); else byPreview.set(key,[i])
  })
  return byPreview
}

/** Short visual contexts for flat file lists; the full path remains in the row's name and tooltip. */
export function compactParentLabels(files: readonly PathItem[]): Map<string, string> {
  const parents = distinctParentLabels(files)
  const groups = new Map<string, PathItem[]>()
  for (const file of files) {
    if (!parents.has(file.docId)) continue
    const basename = file.path.slice(file.path.lastIndexOf('/') + 1)
    const group = groups.get(basename)
    if (group) group.push(file); else groups.set(basename, [file])
  }
  const hints = new Map<string, string>()
  for (const group of groups.values()) {
    // Separate roots are shorter and easier to recognize when they alone identify each copy.
    const rootsDistinguish = new Set(group.map(file => file.rootId)).size === group.length
    const items = group.map(file => ({id:file.docId, label:rootsDistinguish ? file.rootId : parents.get(file.docId)!}))
    items.sort((a,b) => a.label < b.label ? -1 : a.label > b.label ? 1 : 0)
    const labels = items.map(({label}) => Array.from(segmenter.segment(label), part => part.segment))
    const previews = labels.map((current,i) => {
      const prefix = Math.max(sharedPrefix(current,labels[i-1] ?? []),sharedPrefix(current,labels[i+1] ?? []))
      // Don't let a clipped shared prefix consume the only space for the difference.
      const start = prefix >= 4 ? Math.min(prefix-1, current.length-2) : 0
      return start > 0 ? '…'+current.slice(start).join('') : items[i].label
    })
    for (const indices of hintGroups(previews).values()) {
      if (indices.length < 2) continue
      // Different source branches can abbreviate to the same tail: give only these
      // rows a tiny branch marker from the first place their full labels differ.
      const shared = sharedPrefix(labels[indices[0]],labels[indices[indices.length-1]])
      for (const i of indices) {
        const from = Math.max(0,Math.min(shared,labels[i].length-2))
        const branch = labels[i].slice(from,from+2).join('')
        previews[i] = branch+'·'+previews[i].replace(/^…/u,'')
      }
    }
    // In a very crowded namespace, readable branch fragments themselves may still
    // clash. Reserve the visible prefixes, numbering only the remaining ties.
    const buckets = hintGroups(previews)
    const reserved = new Set(buckets.keys())
    let ordinal = 1
    for (const indices of buckets.values()) {
      for (const i of indices.slice(1)) {
        const context = previews[i]
        let candidate: string, key: string
        do {
          candidate = (ordinal++).toString(36)+'·'+context
          key = hintKey(candidate)
        } while (reserved.has(key))
        reserved.add(key)
        previews[i] = candidate
      }
    }
    items.forEach(({id},i) => hints.set(id,previews[i]))
  }
  return hints
}
