import { Fragment, type ReactNode } from 'react'

// Deliberately a bounded, local preview of basic Markdown. Original bytes are never
// reconstructed from this DOM. In particular, note text is not executed as HTML,
// and pasting Markdown cannot load an image or visit an external address.
const inlinePattern=/(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]\n]+\]\([^()\s]+\))/g
function inline(text:string){
  return text.split(inlinePattern).map((p,i)=>{
    if(p.startsWith('`')&&p.endsWith('`')&&p.length>2)return <code key={i}>{p.slice(1,-1)}</code>
    if(p.startsWith('**')&&p.endsWith('**')&&p.length>4)return <strong key={i}>{p.slice(2,-2)}</strong>
    if(p.startsWith('~~')&&p.endsWith('~~')&&p.length>4)return <del key={i}>{p.slice(2,-2)}</del>
    if(p.startsWith('*')&&p.endsWith('*')&&p.length>2)return <em key={i}>{p.slice(1,-1)}</em>
    const link=/^\[([^\]]+)\]\(([^()\s]+)\)$/.exec(p)
    if(link)return <span key={i} className="directory-note-link" title={link[2]}>{link[1]}</span>
    return p
  })
}
export function NotePreview({text}:{text:string}){
  if(text.length>32768)return <span className="directory-plain">{text}</span>
  const lines=text.split('\n')
  if(lines.length>512)return <span className="directory-plain">{text}</span>
  const out:ReactNode[]=[]
  for(let i=0;i<lines.length;i++){
    const line=lines[i],fence=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if(fence){
      const mark=fence[1],start=i,body:string[]=[]
      for(i++;i<lines.length;i++){
        const t=lines[i].trim();if(t.length>=mark.length&&[...t].every(c=>c===mark[0]))break
        body.push(lines[i])
      }
      out.push(<code key={start} className="directory-fenced">{body.join('\n')||'\u00a0'}</code>);continue
    }
    const heading=/^ {0,3}#{1,6}\s+(.+)$/.exec(line),quote=/^ {0,3}>\s?(.*)$/.exec(line),item=/^(\s*)([-+*]|\d+[.)])\s+(.+)$/.exec(line)
    const body=heading?.[1]??quote?.[1]??(item?item[1]+(item[2].length===1?'•':item[2])+' '+item[3]:line)
    out.push(<span key={i} className={heading?'directory-note-heading':quote?'directory-note-quote':'directory-note-line'}>{inline(body||'\u00a0')}</span>)
  }
  return <Fragment>{out}</Fragment>
}
