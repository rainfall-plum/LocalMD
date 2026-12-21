import {headingTargets} from '../shared/headingTargets'

// Host-side TOC generation works on the original source: only the owned
// marker block is replaced, never a reserialized editor document.
function headingText(source:string):string {
  const saved:string[]=[]
  let marker='\u0001'
  while(source.includes(marker))marker+='\u0001'
  const protect=(s:string)=>marker+(saved.push(s)-1)+'\u0002'
  // Escaped punctuation and matched code spans are literal, including "*"
  // and "_". Keep these out of the emphasis/link recognizers below.
  const next=new Map<number,number>(),byWidth=new Map<number,number>()
  const runs=Array.from(source.matchAll(/\x60+/g))
  for(let i=runs.length-1;i>=0;i--){
    const run=runs[i],w=run[0].length,other=byWidth.get(w)
    if(other!==undefined)next.set(run.index,other)
    byWidth.set(w,run.index)
  }
  let text=''
  for(let i=0;i<source.length;){
    if(source[i]==='\\'&&/[!-/:-@[-\x60{-~]/.test(source[i+1]??'')){text+=protect(source[i+1]);i+=2;continue}
    if(source.charCodeAt(i)===96){
      let j=i+1;while(source.charCodeAt(j)===96)j++
      const end=next.get(i)
      if(end!==undefined){
        let code=source.slice(j,end).replace(/\n/g,' ')
        if(/^ .* $/s.test(code)&&/[^ ]/.test(code))code=code.slice(1,-1)
        text+=protect(code);i=end+(j-i);continue
      }
      text+=protect(source.slice(i,j));i=j;continue
    }
    text+=source[i++]
  }
  text=text.replace(/<!--[\s\S]*?-->/g,'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1')
  // Only paired delimiters are formatting. In particular, an intraword
  // underscore such as "read_me" remains a real part of the rendered title.
  for(let pass=0;pass<3;pass++){
    const reduced=text.replace(/(?<![\p{L}\p{M}\p{N}_])(_{1,3})(?![\s_])(.+?)(?<![\s_])\1(?![\p{L}\p{M}\p{N}_])/gu,'$2')
      .replace(/(\*{1,3}|~~)(?!\s)(.+?)(?<!\s)\1/g,'$2')
    if(reduced===text)break
    text=reduced
  }
  return text.replace(new RegExp(marker+'(\\d+)\\u0002','g'),(_,index)=>saved[Number(index)]).trim()
}
export function generateContents(text:string) {
  const start='<!-- localmd:toc:start -->', end='<!-- localmd:toc:end -->'
  const lines=text.split('\n')
  const headings:{level:number;title:string;explicit?:string}[]=[]
  let fence='',comment=false,first=-1,last=-1
  let insert=0,paragraph=-1
  if(lines[0]==='---'){
    const boundary=lines.findIndex((line,i)=>i>0&&/^(---|\.\.\.)\s*$/.test(line))
    if(boundary<0)throw Error('请先闭合文档头部的 YAML。')
    insert=boundary+1
  }
  function add(level:number,raw:string){
    // Vditor writes an optional heading-property ID as a trailing {id}.
    // A literal brace escaped in Markdown or enclosed by a code span does not match.
    const suffix=/(?<!\\)\{([^{}\n]+)\}\s*$/u.exec(raw)
    const title=headingText(suffix?raw.slice(0,suffix.index):raw)
    if(title||suffix)headings.push({level,title,explicit:suffix?.[1]})
  }
  for(let i=insert;i<lines.length;i++){
    const line=lines[i]
    if(comment){if(line.includes('-->'))comment=false;continue}
    const mark=/^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line)
    if(mark){
      if(!fence)fence=mark[1]
      else if(mark[1][0]===fence[0]&&mark[1].length>=fence.length&&!mark[2].trim())fence=''
      paragraph=-1;continue
    }
    if(fence)continue
    if(line===start){if(first>=0)throw Error('检测到多个自动目录。');first=i;paragraph=-1;continue}
    if(line===end){if(last>=0||first<0)throw Error('自动目录标记不完整。');last=i;paragraph=-1;continue}
    if(first>=0&&last<0)continue
    if(/^ {0,3}<!--/.test(line)){comment=!line.includes('-->');paragraph=-1;continue}
    const h=/^ {0,3}(#{1,6})\s+(.+)$/.exec(line)
    if(h){
      if(h[1]==='#'&&i===insert)insert++
      add(h[1].length,h[2].replace(/\s+#+\s*$/,''))
      paragraph=-1;continue
    }
    const underline=/^ {0,3}(=+|-+)[\t ]*$/.exec(line)
    if(underline&&paragraph>=0){
      const level=underline[1][0]==='='?1:2
      if(level===1&&paragraph===insert)insert=i+1
      add(level,lines.slice(paragraph,i).map(s=>s.trim()).join(' '))
      paragraph=-1;continue
    }
    // Only an ordinary top-level paragraph can become a Setext heading.
    if(!line.trim()||/^(?: {4}|\t| {0,3}(?:[>#<]|[-+*]\s|\d+[.)]\s|(?:[-*_]\s*){3,}$))/.test(line)||underline)paragraph=-1
    else if(paragraph<0)paragraph=i
  }
  if(first>=0&&last<0)throw Error('自动目录标记不完整。')
  const targets=headingTargets(headings)
  const linked=headings.flatMap((h,i)=>h.title&&targets[i].id?[{...h,id:targets[i].id}]:[])
  if(!linked.length)throw Error('未找到可用的 Markdown 标题。')
  const min=Math.min(...linked.map(h=>h.level))
  const fragment=(id:string)=>id.replace(/[^\p{L}\p{M}\p{N}_.-]/gu,c=>encodeURIComponent(c).replace(/[()]/g,p=>'%'+p.charCodeAt(0).toString(16)))
  const list=linked.map(h=>'  '.repeat(h.level-min)+'- ['+h.title.replace(/[\[\]\\*_\x60~]/g,'\\$&')+'](#'+fragment(h.id)+')')
  const toc=[start,'',...list,'',end]
  if(first>=0)lines.splice(first,last-first+1,...toc)
  else lines.splice(insert,0,...(insert?['']:[]),...toc,'')
  return lines.join('\n')
}
