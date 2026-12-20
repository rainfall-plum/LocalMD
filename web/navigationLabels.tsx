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
