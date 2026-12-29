// The copy surface is an export, not a Markdown serializer or a save path.
// Only source ranges with structural witnesses may be stripped. All other
// bytes, including unsupported author syntax and ordinary comments, survive.
export type PortableMarkdownWarning='unverifiedMarkers'|'headingAnchors'|'relativeResources'|'localAsset'|'fragmentDependencies'|'truncated'
export type PortableMarkdownOptions={
  /** A pinned parser observation, not a serializer. Optional for plain Markdown. */
  render?:(source:string)=>string
  /** The caller has checked catalog ownership AND the current body checksum. */
  verifiedGeneratedIndex?:boolean
  fragment?:boolean
  truncated?:boolean
}
export type PortableMarkdownResult={text:string;warnings:PortableMarkdownWarning[];converted:number}
type Node={Type?:string;Data?:string;Children?:Node[];ListData?:{Typ?:number};[key:string]:unknown}
type Kind='fold'|'ol'|'tocStart'|'tocEnd'|'index'
type Candidate={kind:Kind;token:string;start:number;end:number;insertAt:number;insertEnd:number;id:string}
type Visit={node:Node;parents:Node[]}
const kids=(n:Node|undefined)=>n?.Children??[]
const kind=(n:Node|undefined)=>n?.Type
const bullet=(n:Node|undefined)=>kind(n)==='NodeList'&&(n?.ListData?.Typ??0)===0
const ordered=(n:Node|undefined)=>kind(n)==='NodeList'&&n?.ListData?.Typ===1
const heading=(n:Node|undefined)=>kind(n)==='NodeHeading'
const head=(n:Node|undefined)=>kind(n)==='NodeParagraph'||heading(n)
const maxSource=128*1024,maxCandidates=128
const maxJson=8*1024*1024,maxNodes=32768,maxDepth=128
export const indexHeader=/^\uFEFF?<!-- localmd:directory-index-v1 ([0-9a-f-]{36}) ([0-9a-f]{64}) -->\r?\n/
export function needsPortableProof(source:string){
  return source.includes('lmd:toggle')||source.includes('<!-- localmd:ol:')||source.includes('<!-- localmd:toc:')||indexHeader.test(source)
}
function parse(source:string,render:(source:string)=>string):Node|undefined{
  try{
    const json=render(source);if(json.length>maxJson)return
    const ast=JSON.parse(json) as Node
    if(kind(ast)!=='NodeDocument')return
    const work:[Node,number][]=[[ast,0]];let count=0
    while(work.length){
      const [n,d]=work.pop()!
      if(!n||typeof n!=='object'||typeof n.Type!=='string'||d>maxDepth||++count>maxNodes||
        (n.Children!==undefined&&!Array.isArray(n.Children)))return
      for(const child of kids(n))work.push([child,d+1])
    }
    return ast
  }catch{return}
}
function visits(root:Node):Visit[]{
  const out:Visit[]=[],work:Visit[]=[{node:root,parents:[]}]
  while(work.length){const v=work.pop()!;out.push(v)
    const parents=[...v.parents,v.node]
    for(const node of kids(v.node).slice().reverse())work.push({node,parents})
  }
  return out
}
function replaceRanges(source:string,edits:readonly {start:number;end:number;text?:string}[]){
  let text=source
  for(const e of [...edits].sort((a,b)=>b.start-a.start))text=text.slice(0,e.start)+(e.text??'')+text.slice(e.end)
  return text
}
function candidates(source:string,verifiedGeneratedIndex:boolean):Candidate[]|undefined{
  let prefix='LOCALMDPORTABLEPROBE'
  while(source.includes(prefix)){prefix+='X';if(prefix.length>40)return}
  const out:Candidate[]=[]
  function add(kind:Kind,start:number,end:number,insertAt:number,insertEnd:number){
    out.push({kind,start,end,insertAt,insertEnd,token:source.slice(insertAt,insertEnd),id:prefix+out.length+'Z'})
  }
  for(const m of source.matchAll(/(?<!`)`lmd:toggle`(?!`)[ \t]+/g)){
    add('fold',m.index,m.index+m[0].length,m.index+1,m.index+11)
    if(out.length>maxCandidates)return
  }
  for(const m of source.matchAll(/<!-- localmd:(?:ol:[1ai]|toc:(?:start|end)) -->/g)){
    const token=m[0].slice(5,-4),k=token.startsWith('localmd:ol:')?'ol':token.endsWith(':start')?'tocStart':'tocEnd'
    // Restrict TOC to its canonical own line. The AST separately proves
    // root ownership and pairing with a link-only list.
    if(k!=='ol'){
      const lineStart=source.lastIndexOf('\n',m.index-1)+1
      const lineEnd=source.indexOf('\n',m.index)
      if(source.slice(lineStart,m.index)!==''||!/^\r?$/.test(source.slice(m.index+m[0].length,lineEnd<0?source.length:lineEnd)))continue
    }
    add(k,m.index,m.index+m[0].length,m.index+5,m.index+m[0].length-4)
    if(out.length>maxCandidates)return
  }
  if(verifiedGeneratedIndex){
    const m=indexHeader.exec(source)
    if(m){const start=m[0].startsWith('\uFEFF')?1:0
      // The header is an owned standalone comment. Keep the file BOM.
      add('index',start,m[0].length,start+5,m[0].length-m[0].match(/\r?\n$/)![0].length-4)
    }
  }
  return out
}
// Match folds.ts's DOM visible-text condition conservatively. AST Data can
// contain invisible destinations, titles, link delimiters, markers or image
// alt text; none of those is a visible fold title. Unknown extensions fail
// closed instead of treating arbitrary AST payload as user-visible text.
const visibleTitleLeaves=new Set(['NodeText','NodeLinkText','NodeCodeSpanContent','NodeBackslashContent'])
const visibleTitleWrappers=new Set(['NodeLink','NodeCodeSpan','NodeBackslash','NodeEmphasis','NodeStrong','NodeStrikethrough','NodeMark','NodeSup','NodeSub'])
function visibleTitle(nodes:Node[]):boolean{
  return nodes.some(n=>visibleTitleLeaves.has(n.Type??'')?!!n.Data?.replace(/\u200b/g,'').trim():
    visibleTitleWrappers.has(n.Type??'')&&visibleTitle(kids(n)))
}
// A cheap bounded advisory scan only. Destinations are never rewritten;
// ordinary Markdown keeps its no-parser fast path. Include bare relative
// paths and reference definitions as well as explicitly dotted paths.
function hasRelativeResource(source:string):boolean{
  const relative=(target:string)=>!!target&&!/^(?:[a-z][\w+.-]*:|#|\/\/)/i.test(target)
  const inline=/!?\[[^\[\]\r\n]{0,512}\]\([ \t]*(?:<([^<>\r\n]{1,2048})>|([^ \t\r\n)]{1,2048}))/g
  const defs=/(?:^|\n)[ \t]{0,3}\[(?!\^)[^\[\]\r\n]{1,512}\]:[ \t]*(?:<([^<>\r\n]{1,2048})>|([^ \t\r\n]{1,2048}))/g
  for(const match of source.matchAll(inline))if(relative(match[1]??match[2]))return true
  for(const match of source.matchAll(defs))if(relative(match[1]??match[2]))return true
  return false
}
function tocList(node:Node):boolean{
  return bullet(node)&&kids(node).length>0&&kids(node).every(item=>{
    const children=kids(item),p=children[0],links=kids(p),link=links[0]
    return kind(item)==='NodeListItem'&&kind(p)==='NodeParagraph'&&links.length===1&&kind(link)==='NodeLink'&&
      kids(link).some(n=>kind(n)==='NodeLinkDest'&&n.Data?.startsWith('#')&&n.Data.length>1)&&
      children.slice(1).every(tocList)
  })
}

export function exportPortableMarkdown(source:string,options:PortableMarkdownOptions={}):PortableMarkdownResult{
  const warnings=new Set<PortableMarkdownWarning>()
  function finish(text:string,converted=0){return {text,warnings:[...warnings],converted}}
  // These are informational only. Never rewrite a link, attachment, explicit
  // anchor, reference or footnote without knowing its destination environment.
  if(source.includes('localmd-asset:'))warnings.add('localAsset')
  if(hasRelativeResource(source))warnings.add('relativeResources')
  if(/(?:^|\n)[ \t]*(?:[-*+] +)?#{1,6}[^\n]{1,4096}\{[^{}\r\n]{1,512}\}[ \t]*(?:\r?\n|$)/.test(source))warnings.add('headingAnchors')
  if(options.fragment&&/\[[^\[\]\r\n]{1,512}\]|\]\(#/.test(source))warnings.add('fragmentDependencies')
  if(options.truncated)warnings.add('truncated')
  if(!needsPortableProof(source))return finish(source)
  const fail=()=>{warnings.add('unverifiedMarkers');return finish(source)}
  if(!options.render||source.length>maxSource)return fail()
  const found=candidates(source,!!options.verifiedGeneratedIndex)
  if(!found||!found.length)return fail()
  const original=parse(source,options.render)
  const marked=parse(replaceRanges(source,found.map(c=>({start:c.insertAt,end:c.insertEnd,text:c.id}))),options.render)
  if(!original||!marked)return fail()
  // Marker probes must not have changed any parser decisions. Restore each
  // unique ASCII probe inside the whole JSON (not just Data) and require
  // identical AST. If a parser encoded a token in some unknown attribute,
  // this comparison fails closed instead of guessing.
  const markedJson=JSON.stringify(marked)
  const byId=new Map(found.map(c=>[c.id,c])),idPattern=new RegExp('(?:'+found.map(c=>c.id).join('|')+')','g')
  const restore=(s:string)=>s.replace(idPattern,id=>byId.get(id)!.token)
  if(restore(markedJson)!==JSON.stringify(original))return fail()
  const known:Candidate[]=[],removed=new Set<Node>(),trim=new Map<Node,number>()
  const toc:{candidate:Candidate;node:Node;pos:number}[]=[]
  for(const {node,parents} of visits(marked)){
    if(typeof node.Data!=='string')continue
    const parent=parents.at(-1),grand=parents.at(-2),great=parents.at(-3),higher=parents.at(-4)
    const direct=byId.get(node.Data)
    if(direct?.kind==='fold'&&kind(node)==='NodeCodeSpanContent'&&kind(parent)==='NodeCodeSpan'&&head(grand)&&
      kind(great)==='NodeListItem'&&bullet(higher)&&kids(great)[0]===grand&&kids(great).length>1){
      const siblings=kids(grand),pos=heading(grand)?1:0,next=siblings[pos+1]
      if(siblings[pos]===parent&&kind(next)==='NodeText'&&/^[ \t]+/.test(next.Data??'')&&visibleTitle(siblings.slice(pos+1))){
        const whitespace=/^[ \t]+/.exec(next.Data!)![0].length
        // The exact source suffix removed after the code span must equal
        // the AST's label separator. Otherwise preserve the original form.
        if(direct.end-direct.insertEnd-1===whitespace){
          known.push(direct);removed.add(parent!);trim.set(next,whitespace)
        }
      }
    }
    const comment=/^<!-- ([A-Z0-9]+) -->$/.exec(node.Data),c=comment?byId.get(comment[1]):undefined
    if(c?.kind==='ol'&&kind(node)==='NodeInlineHTML'&&head(parent)&&kind(grand)==='NodeListItem'&&
      ordered(great)&&kind(higher)==='NodeListItem'&&kids(grand)[0]===parent&&kids(great)[0]===grand){
      known.push(c);removed.add(node)
    }
    if(c&&(c.kind==='tocStart'||c.kind==='tocEnd')&&kind(node)==='NodeHTMLBlock'&&parent===marked)
      toc.push({candidate:c,node,pos:kids(marked).indexOf(node)})
    if(c?.kind==='index'&&kind(node)==='NodeHTMLBlock'&&parent===marked&&kids(marked)[0]===node){
      known.push(c);removed.add(node)
    }
  }
  if(indexHeader.test(source)&&!options.verifiedGeneratedIndex)warnings.add('unverifiedMarkers')
  if(toc.length===2&&toc[0].candidate.kind==='tocStart'&&toc[1].candidate.kind==='tocEnd'&&toc[0].pos+1<toc[1].pos&&kids(marked).slice(toc[0].pos+1,toc[1].pos).every(tocList)){
    for(const t of toc){known.push(t.candidate);removed.add(t.node)}
  }else if(toc.length)warnings.add('unverifiedMarkers')
  // Only mutation of this temporary parsed AST, never model/source state.
  // Build the expected tree with disclosure tokens/comment nodes removed;
  // merge adjacent plain text when removing an inline metadata annotation.
  function project(n:Node){
    if(trim.has(n))n.Data=n.Data!.slice(trim.get(n))
    if(n.Children){
      const next:Node[]=[]
      for(const child of n.Children){
        if(removed.has(child))continue
        project(child)
        if(trim.has(child)&&child.Data==='')continue
        const prev=next.at(-1),plain=(x:Node|undefined)=>kind(x)==='NodeText'&&Object.keys(x!).every(k=>k==='Type'||k==='Data')
        if(plain(prev)&&plain(child))prev!.Data=(prev!.Data??'')+(child.Data??'')
        else next.push(child)
      }
      n.Children=next
    }
  }
  if(!known.length)return finish(source)
  const edits=[...new Map(known.map(c=>[c.start,c])).values()]
  const text=replaceRanges(source,edits)
  if(text===source)return finish(source)
  project(marked)
  const after=parse(text,options.render)
  if(!after||JSON.stringify(after)!==restore(JSON.stringify(marked)))return fail()
  return finish(text,edits.length)
}

export function portableWarningText(warnings:readonly PortableMarkdownWarning[]){
  const labels:Record<PortableMarkdownWarning,string>={
    unverifiedMarkers:'部分本机格式无法确认，已保留原文',
    headingAnchors:'显式标题锚点的外部兼容性取决于目标编辑器',
    relativeResources:'相对图片或附件链接需保持目录关系',
    localAsset:'本机图片资源需要另行携带附件',
    fragmentDependencies:'片段中的跨块引用可能需要原文定义',
    truncated:'当前内容是截断的预览，并非全文'
  }
  return warnings.map(w=>labels[w]).join('；')
}
