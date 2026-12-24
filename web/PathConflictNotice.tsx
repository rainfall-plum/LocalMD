import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'

/** Compare the original Unicode scalars; normalizing them would erase the distinguishing evidence. */
export function differingCodePoints(paths: readonly string[]): string[] {
  const names = paths.map(p => Array.from(p))
  if (names.length < 2) return names.map(() => '')
  const first = names[0], limit = names.reduce((n, p) => Math.min(n, p.length), first.length)
  let start = 0, end = 0
  while (start < limit && names.every(p => p[start] === first[start])) start++
  while (end < limit - start && names.every(p => p[p.length - end - 1] === first[first.length - end - 1])) end++
  const sameLength = names.every(p => p.length === first.length)
  const common = sameLength ? first.map((c,i) => names.every(p => p[i] === c)) : []
  return names.map(chars => chars.slice(start, chars.length - end)
    .filter((_,i) => !common[start+i])
    .map(c => 'U+' + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4,'0')).join(' '))
}

export function PathConflictNotice({rows}: {rows: readonly {rootId: string; paths: string[]}[]}) {
  const [expanded, setExpanded] = useState(false)
  return <div className="banner warn path-conflict-notice" role="status">
    <AlertTriangle size={15} aria-hidden="true"/>
    <details aria-label="文档身份隔离说明" onToggle={e=>setExpanded(e.currentTarget.open)}>
      <summary>{rows.length} 组旧文档身份已隔离，原文件未被修改。</summary>
      {expanded && <>
        <p>下列路径是触发隔离时的记录，不代表这些文件目前仍冲突。请在资源管理器核对并备份原文件，改用互不冲突的新名称后可以作为新文档使用。旧草稿和历史仍在状态库中，暂不能通过界面恢复到新文档。请勿删除原文件或清空状态库。</p>
        <ul>{rows.map(row=>{
          const codes = differingCodePoints(row.paths)
          return <li key={row.rootId+JSON.stringify(row.paths)}>{row.paths.map((p,i)=><div key={p} className="conflict-path">
            <bdi>{row.rootId}/{p}</bdi>{row.paths.length > 1 && <small>差异字符：<bdi>{codes[i] || '此处无字符'}</bdi></small>}
          </div>)}</li>
        })}</ul>
      </>}
    </details>
  </div>
}