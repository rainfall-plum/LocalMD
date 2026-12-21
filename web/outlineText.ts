export function generateContents(text:string) {
  const start='<!-- localmd:toc:start -->', end='<!-- localmd:toc:end -->'
  const lines=text.split('\n')
  const headings:{level:number;title:string;id:string}[]=[]
  const used=new Set<string>()
  let fence='',first=-1,last=-1
  let insert=0
  if(lines[0]==='---'){
    const boundary=lines.findIndex((line,i)=>i>0&&/^(---|\.\.\.)\s*$/.test(line))
    if(boundary<0)throw Error('请先闭合文档头部的 YAML。')
    insert=boundary+1
  }
  for(let i=insert;i<lines.length;i++){
    const line=lines[i]
    const mark=/^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line)
    if(mark){
      if(!fence)fence=mark[1]
      else if(mark[1][0]===fence[0]&&mark[1].length>=fence.length&&!mark[2].trim())fence=''
      continue
    }
    if(fence)continue
    if(line===start){if(first>=0)throw Error('检测到多个自动目录。'); first=i;continue}
    if(line===end){if(last>=0||first<0)throw Error('自动目录标记不完整。');last=i;continue}
    if(first>=0&&last<0)continue
    const h=/^ {0,3}(#{1,6})\s+(.+)$/.exec(line)
    if(!h)continue
    if(h[1]==='#'&&i===insert)insert++
    const title=h[2].replace(/\s+#+\s*$/,'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/[\x60*~]/g,'').trim()
    const base=title.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu,'').replace(/\s+/g,'-')
    if(!base)continue
    let id=base,n=1
    while(used.has(id))id=base+'-'+n++
    used.add(id)
    headings.push({level:h[1].length,title,id})
  }
  if(first>=0&&last<0)throw Error('自动目录标记不完整。')
  if(!headings.length)throw Error('未找到可用的 Markdown 标题。')
  const min=Math.min(...headings.map(h=>h.level))
  const list=headings.map(h=>'  '.repeat(h.level-min)+'- ['+h.title.replace(/[\[\]\\]/g,'\\$&')+'](#'+h.id+')')
  const toc=[start,'',...list,'',end]
  if(first>=0)lines.splice(first,last-first+1,...toc)
  else lines.splice(insert,0,...(insert?['']:[]),...toc,'')
  return lines.join('\n')
}
