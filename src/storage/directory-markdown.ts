import { hash } from './files.js'

export type DirectoryChild={id:string;kind:'doc'|'folder';name:string;path:string;docId?:string}
export type DirectoryNote={after:string|null;text:string}
export type DirectoryPage={root:string;path:string;folderId:string;title:string;children:DirectoryChild[];
  notes:DirectoryNote[];indexDocId?:string;revision:string;writable:boolean;notice?:string}

const esc=(s:string)=>s.replace(/([\\`*_{}\[\]<>#!|])/g,'\\$1')
const tag=(s:string)=>hash(s).slice(0,16)
const header=(title:string)=>'# '+esc(title)
const childLine=(c:DirectoryChild)=>'- ['+esc(c.name)+'](./'+encodeURIComponent(c.name).replace(/[!'()*]/g,x=>'%'+x.charCodeAt(0).toString(16))+ (c.kind==='folder'?'/':'')+')'
const marker='<!-- localmd:'
// Generated links remain readable in any Markdown viewer. Only the marker-adjacent
// title/link lines belong to LocalMD; every character between them belongs to the user.
export function directoryMarkdown(token:string,title:string,children:DirectoryChild[],notes:DirectoryNote[],previous:DirectoryNote[] = []) {
  const by=new Map(notes.map(n=>[n.after,n.text])), h=header(title), active=new Set(children.map(c=>c.id))
  const old=new Map(previous.map(n=>[n.after,n.text])), held=new Map<string|null,DirectoryNote[]>()
  let before:string|null=null
  for(const n of previous){
    if(n.after===null||active.has(n.after)){before=n.after;continue}
    if(!n.text)continue
    if(!held.has(before))held.set(before,[])
    held.get(before)!.push(n)
  }
  function prose(id:string|null){
    const current=by.get(id)??'',dormant=held.get(id)??[]
    if(!dormant.length)return current
    const suffix=dormant.map(n=>n.text).join('\n\n'), own=old.get(id)??''
    // The UI projects missing slots temporarily onto their preceding visible
    // sibling. Never turn that projection into a change of persisted identity.
    // If the owner explicitly rewrites the joined paragraph, respect that edit.
    const prior=[own,suffix].filter(Boolean).join('\n\n')
    const prefix=current===prior?own:current===suffix?'':current.endsWith('\n\n'+suffix)?current.slice(0,-suffix.length-2):undefined
    if(prefix===undefined)return current
    return prefix+dormant.map(n=>'\n\n'+marker+'hold '+n.after+' -->\n\n'+n.text).join('')
  }
  let text=marker+'page-v1 '+token+' '+tag(h)+' -->\n'+h+'\n\n'+prose(null)
  for(const child of children){
    const line=childLine(child)
    text+='\n\n'+marker+'child '+child.id+' '+tag(line)+' -->\n'+line+'\n\n'+prose(child.id)
  }
  return text
}
export function allowedNote(text:string){return !text.includes(marker)&&!text.includes('\0')&&!/[\ud800-\udfff]/u.test(text)}
export function parseDirectoryMarkdown(token:string,text:string):DirectoryNote[]|undefined {
  const start=/^<!-- localmd:page-v1 ([0-9a-f-]{36}) ([a-f0-9]{16}) -->\n(#[^\n]*)\n\n/.exec(text)
  if(!start||start[1]!==token||tag(start[3])!==start[2])return
  const chunks=text.slice(start[0].length).split(/\n\n<!-- localmd:(?=child |hold )/)
  if(!allowedNote(chunks[0]))return
  const notes:DirectoryNote[]=[{after:null,text:chunks[0]}], seen=new Set<string>()
  for(let i=1;i<chunks.length;i++){
    const m=/^child ([fd]:[a-f0-9]{32}) ([a-f0-9]{16}) -->\n(- \[[^\n]*)\n\n/.exec(chunks[i])
    const hold=m?null:/^hold ([fd]:[a-f0-9]{32}) -->\n\n/.exec(chunks[i]), part=m??hold
    if(!part||seen.has(part[1])||(m&&tag(m[3])!==m[2]))return
    const bytes=chunks[i].slice(part[0].length)
    if(!allowedNote(bytes))return
    seen.add(part[1]); notes.push({after:part[1],text:bytes})
  }
  return notes
}
// On removal/move retain the former slot's prose after the preceding surviving
// sibling (or at the beginning). Never attach it to a namesake replacement.
export function retargetNotes(notes:DirectoryNote[],children:DirectoryChild[]):DirectoryNote[] {
  const ids=new Set(children.map(c=>c.id)), out=new Map<string|null,string>()
  let anchor:string|null=null
  for(const n of notes){
    if(n.after===null||ids.has(n.after))anchor=n.after
    if(n.text)out.set(anchor,out.has(anchor)?out.get(anchor)+'\n\n'+n.text:n.text)
  }
  return [...out].map(([after,text])=>({after,text}))
}
