import {hash} from './files.js'

export type IndexChild={id:string;kind:'folder'|'doc';name:string;path:string;docId?:string;target?:string}
const escape=(s:string)=>s.replace(/([\\`*_{}\[\]<>#!|~&$])/g,'\\$1')
const segment=(name:string)=>encodeURIComponent(name).replace(/[!'()*]/g,x=>'%'+x.charCodeAt(0).toString(16))
const link=(c:IndexChild)=>'- ['+escape(c.name)+'](./'+(c.target?c.target.split('/').map(segment).join('/'):segment(c.name)+(c.kind==='folder'?'/':''))+')'
export function generatedMarkdown(token:string,title:string,children:IndexChild[]){
  const body='# '+escape(title)+'\n\n'+children.map(link).join('\n')+(children.length?'\n':'')
  return '<!-- localmd:directory-index-v1 '+token+' '+hash(body)+' -->\n'+body
}
// Validate the whole body. An external edit must never be replaced by a new
// generated list, not even if its original title and some links still match.
export function validGeneratedMarkdown(token:string,text:string){
  const m=/^<!-- localmd:directory-index-v1 ([0-9a-f-]{36}) ([0-9a-f]{64}) -->\n/.exec(text)
  return !!m&&m[1]===token&&hash(text.slice(m[0].length))===m[2]
}
