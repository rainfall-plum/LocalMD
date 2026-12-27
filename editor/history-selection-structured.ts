// Bounded, synchronous source ↔ rich selection witness for a narrow
// Markdown projection. No parser, serializer, source mutation, selection
// mutation, document IDs or text searches. Equal labels are distinguished
// only by the complete ordered DOM/source structure. Never retain a map
// across an event, render, source revision or mode change.
import type {EditMode} from './edit-context'
import {emptyTaskSourceAttr} from './empty-task-preservation'

type RichMode=Exclude<EditMode,'sv'>
type Point=Readonly<{node:Node;offset:number}>
type Root=HTMLElement|DocumentFragment
type LabelKind='paragraph'|'heading'|'list'
type TextPart=Readonly<{node:Text;data:string;from:number}>
type Label=Readonly<{
  host:HTMLElement;path:readonly number[];kind:LabelKind;start:number;text:string
  first:number;last:number;display:string;skip:number;sentinel:boolean
  nodes:readonly Node[];parts:readonly TextPart[]
  control?:Readonly<{input:HTMLInputElement;checked:boolean}>
}>
export type StructuredSelectionMap=Readonly<{
  root:Root;source:string;mode:RichMode;labels:readonly Label[]
}>
const MAX_LENGTH=256*1024,MAX_BLOCKS=512,MAX_NODES=4096,MAX_DEPTH=64
const forbidden='[hidden],[aria-hidden="true"],[contenteditable="false"],[data-lmd-fold],[data-lmd-fold-body],[data-lmd-standalone-image],.vditor-ir__preview,.vditor-wysiwyg__preview,.vditor-preview'
const taskLabel='vditor-task'
const plainList=/^[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Presentation}\u200d\ufe0f \t.,!?;:\-，。！？；：、]*$/u
const listRow=/^( *)([-+*]|\d{1,9}[.)])(?:( {1,4})(?=\S|$)|(?=$))/
const taskRow=/^\[([ xX])\]([ \t]+)(.*)$/
const boundary=(source:string,at:number)=>Number.isSafeInteger(at)&&at>=0&&at<=source.length&&
 !(at>0&&at<source.length&&source.charCodeAt(at-1)>=0xd800&&source.charCodeAt(at-1)<=0xdbff&&source.charCodeAt(at)>=0xdc00&&source.charCodeAt(at)<=0xdfff)
const list=(e:Node):e is HTMLElement=>e instanceof HTMLElement&&e.matches('ul,ol')
const dialect=(marker:string)=>/^[-+*]$/.test(marker)?marker:/^\d{1,9}[.)]$/.test(marker)?marker.at(-1):undefined
const visible=(e:HTMLElement)=>!e.matches(forbidden)&&e.style.display!=='none'&&e.style.visibility!=='hidden'
const sameChecked=(c:HTMLInputElement,checked:boolean)=>c.checked===checked&&c.hasAttribute('checked')===checked
const caretMarker=(n:Node)=>n instanceof HTMLElement&&n.tagName==='WBR'&&!n.attributes.length
function groupKey(e:Node|undefined):string|undefined{
  if(!e||!list(e))return
  const d=dialect(e.getAttribute('data-marker')||''),first=e.firstElementChild
  return d&&first?.matches('li')?e.tagName+d+Number(first.classList.contains(taskLabel)):undefined
}
function taskSpelling(li:HTMLElement){
  const m=/^([ xX]):([st]{1,256})$/.exec(li.getAttribute(emptyTaskSourceAttr)||'')
  return m?{marker:m[1],separator:m[2].replaceAll('s',' ').replaceAll('t','\t')}:undefined
}
function checkTaskDisplay(li:HTMLElement,sourceMarker:string,sep:string,label:string,display:string,cb:HTMLInputElement):number|undefined{
  const checked=sourceMarker!==' '
  if(!sameChecked(cb,checked)||sep.length>256)return
  const hasMeta=li.hasAttribute(emptyTaskSourceAttr),meta=taskSpelling(li)
  if(hasMeta){
    if(!meta||sourceMarker!==(checked?(meta.marker==='x'?'x':'X'):' '))return
    if(!label){
      // S4 consumes a real native empty checkbox, its exact persisted
      // separator witness, and any explicitly typed extra spaces.
      if(!/^ [ \t]*$/.test(display)||sep!==meta.separator+display.slice(1))return
      return display.length
    }
    if(sep===meta.separator&&display===' '+label)return 1
    return
  }
  // For an ordinary nonempty task, all authored separator characters must
  // be visible in exactly the corresponding primary Text run. An empty
  // native task requires an actual checkbox + exact explicit separator.
  if(display===sep+label)return sep.length
}

export function structuredSelectionMap(pane:Root,source:string,mode:RichMode,live=true):StructuredSelectionMap|undefined{
  if(source.length>MAX_LENGTH||/[\r\u0000\ufeff]/.test(source)||
    live&&(!(pane instanceof HTMLElement)||!pane.isConnected||!pane.isContentEditable)||pane.childNodes.length>MAX_BLOCKS)return
  const labels:Label[]=[]
  let at=0,nodes=0,units=0,lists=0
  const visit=(e:HTMLElement)=>++nodes<=MAX_NODES&&visible(e)&&(!live||e.isContentEditable)
  const consume=(s:string)=>{if(source.slice(at,at+s.length)!==s)return false;at+=s.length;return true}
  const lineEnd=(from:number)=>{const i=source.indexOf('\n',from);return i<0?source.length:i}
  const readLabel=(host:HTMLElement,first:number,last:number)=>{
    const parts:TextPart[]=[],all:Node[]=[]
    let length=0
    for(let i=first;i<last;i++){
      if(++nodes>MAX_NODES)return
      const n=host.childNodes[i];if(!n)return
      all.push(n)
      if(n instanceof Text){
        if((units+=n.length)>MAX_LENGTH)return
        parts.push(Object.freeze({node:n,data:n.data,from:length}));length+=n.length
      }else if(caretMarker(n)){/* caret bookmark: no label characters */}
      else if(n instanceof HTMLBRElement&&last-first===1){/* exact empty paragraph */}
      else return
    }
    return {display:parts.map(p=>p.data).join(''),parts,all}
  }
  const append=(host:HTMLElement,path:readonly number[],kind:LabelKind,start:number,text:string,first:number,last:number,
      read:NonNullable<ReturnType<typeof readLabel>>,skip=0,sentinel=false,control?:Label['control'])=>{
    if(labels.length>=MAX_BLOCKS)return false
    labels.push(Object.freeze({host,path:Object.freeze([...path]),kind,start,text,first,last,
      display:read.display,skip,sentinel,nodes:Object.freeze(read.all),parts:Object.freeze(read.parts),
      ...(control?{control:Object.freeze(control)}:{})}))
    return true
  }

  function textBlock(e:HTMLElement,path:readonly number[]){
    const paragraph=e instanceof HTMLParagraphElement,heading=/^H[1-6]$/.test(e.tagName)
    if(!paragraph&&!heading||e.getAttribute('data-block')!=='0'||!visit(e))return false
    const prefix=heading?'#'.repeat(Number(e.tagName[1]))+' ':''
    if(heading&&(e.getAttribute('data-marker')!==prefix.trim()||e.hasAttribute('data-id')))return false
    let first=0
    if(heading&&mode==='ir'&&e.firstChild instanceof HTMLSpanElement&&
      e.firstChild.getAttribute('data-type')==='heading-marker'&&e.firstChild.classList.contains('vditor-ir__marker--heading')&&e.firstChild.textContent===prefix){
      first++;if(++nodes>MAX_NODES)return false
    }
    const read=readLabel(e,first,e.childNodes.length)
    if(!read||!read.display||/[\u200b\r]/.test(read.display)||read.display.startsWith('\n')||read.display.endsWith('\n'))return false
    if(!consume(prefix))return false
    const start=at
    if(!consume(read.display))return false
    // Headings are only ordered anchors for this list helper. The separate
    // heading owner may later prove an exact caret; do not map its markers.
    return append(e,path,paragraph?'paragraph':'heading',start,read.display,first,e.childNodes.length,read)
  }
  function listBlock(el:HTMLElement,path:readonly number[],indent:number,depth:number):boolean{
    if(depth>MAX_DEPTH||indent>MAX_LENGTH||!visit(el)||el.getAttribute('data-block')!=='0')return false
    const d=dialect(el.getAttribute('data-marker')||''),isOrdered=el.tagName==='OL'
    if(!d||(isOrdered?d!=='.'&&d!==')':!/^[-+*]$/.test(d)))return false
    const tight=el.getAttribute('data-tight')==='true'
    if(!tight&&el.hasAttribute('data-tight'))return false
    if(!el.childNodes.length||el.childNodes.length>MAX_BLOCKS)return false
    let looseWitness=false,kind:boolean|undefined
    const rowBreak=()=>{
      if(!tight&&source.slice(at,at+2)==='\n\n'){at+=2;looseWitness=true;return true}
      return consume('\n')
    }
    lists++
    for(let i=0;i<el.childNodes.length;i++){
      const li=el.childNodes[i],liPath=[...path,i]
      if(!(li instanceof HTMLLIElement)||!visit(li)||dialect(li.getAttribute('data-marker')||'')!==d)return false
      if(i&&!rowBreak())return false
      const end=lineEnd(at),line=source.slice(at,end),m=listRow.exec(line)
      if(!m||m[1].length!==indent||dialect(m[2])!==d)return false
      if(i===0&&isOrdered){
        const start=el.getAttribute('start')
        if(start!==null&&!/^\d{1,9}$/.test(start)||Number(start??'1')!==Number.parseInt(m[2],10))return false
      }
      const body=line.slice(m[0].length),t=taskRow.exec(body),isTask=!!t
      if(kind!==undefined&&kind!==isTask||li.classList.contains(taskLabel)!==isTask)return false
      kind=isTask
      const text=isTask?t![3]:body
      // No inferred inline source mapping: only exact direct plain labels.
      if(!plainList.test(text))return false
      const start=at+m[0].length+(t?t[0].length-t[3].length:0)
      let host:HTMLElement=li,hostPath=liPath,childIndex=0,last=li.childNodes.length
      if(!tight){
        if(!(li.childNodes[0] instanceof HTMLParagraphElement))return false
        host=li.childNodes[0];hostPath=[...liPath,0]
        if(!visit(host)||host.getAttribute('data-block')!=='0')return false
        last=host.childNodes.length;childIndex=1
      }else {
        // Primary label must be direct. The only following element
        // containers are explicitly matched nested lists.
        while(childIndex<li.childNodes.length&&!list(li.childNodes[childIndex]))childIndex++
        last=childIndex
      }
      let first=0,cb:HTMLInputElement|undefined
      if(isTask){
        // A native undo bookmark can precede the actual checkbox, but it
        // is not an editable label coordinate.
        while(first<last&&(caretMarker(host.childNodes[first])||host.childNodes[first] instanceof Text&&host.childNodes[first].textContent==='')){
          first++;if(++nodes>MAX_NODES)return false
        }
        const input=host.childNodes[first]
        if(!(input instanceof HTMLInputElement)||input.type!=='checkbox'||++nodes>MAX_NODES)return false
        cb=input;first++
      }else if(li.hasAttribute(emptyTaskSourceAttr))return false
      const read=readLabel(host,first,last)
      if(!read)return false
      let skip=0,sentinel=false
      if(t){
        const n=checkTaskDisplay(li,t[1],t[2],text,read.display,cb!)
        if(n===undefined)return false
        skip=n
      }else if(text===''){
        // Pinned Lute's genuine empty LI has a single zero-width sentinel.
        // This does not turn a bare checkbox-like literal into a task.
        if(read.display!==''&&read.display!=='\u200b')return false
        sentinel=read.display==='\u200b'
        skip=sentinel?1:0
      }else if(read.display!==text)return false
      if(!append(host,hostPath,'list',start,text,first,last,read,skip,sentinel,cb?{input:cb,checked:t![1]!==' '}:undefined))return false
      at=end
      const childIndent=indent+m[2].length+(body===''?1:m[3]?.length??1)
      for(let j=childIndex;j<li.childNodes.length;j++){
        const child=li.childNodes[j]
        if(!list(child)||!rowBreak()||!listBlock(child,[...liPath,j],childIndent,depth+1))return false
      }
    }
    // A loose list here must have an explicit source blank separator; do
    // not infer lazy paragraphs, block continuation or missing syntax.
    return tight||looseWitness
  }

  let prior:Node|undefined
  for(let i=0;i<pane.childNodes.length;i++){
    const e=pane.childNodes[i]
    if(!(e instanceof HTMLElement))return
    // Upstream may create a single trailing editor-only empty paragraph
    // on a click below the final block. With the preceding source already
    // completely proved, ignore only that connected live placeholder;
    // never map the placeholder itself or strip other zero-width content.
    if(live&&pane.isConnected&&i===pane.childNodes.length-1&&i>0&&
       e.tagName==='P'&&e.attributes.length===1&&e.getAttribute('data-block')==='0'&&
       e.childNodes.length===1&&e.firstChild instanceof Text&&e.firstChild.data==='\u200b'&&
       /^\n*$/.test(source.slice(at)))break
    if(i){
      if(source.slice(at,at+2)==='\n\n')at+=2
      else {
        // Lute splits a contiguous list when bullet/ordered dialect or
        // actual task kind changes. Require that concrete grouping witness.
        const a=groupKey(prior),b=groupKey(e)
        if(!a||!b||a===b||!consume('\n'))return
      }
    }
    if(list(e)){if(!listBlock(e,[i],0,0))return}
    else if(!textBlock(e,[i]))return
    prior=e
  }
  if(!lists||!labels.length||!/^\n*$/.test(source.slice(at)))return
  return Object.freeze({root:pane,source,mode,labels:Object.freeze(labels)})
}
function current(map:StructuredSelectionMap,label:Label){
  let node:Node=map.root
  for(const index of label.path){
    const child:Node|undefined=node.childNodes[index]
    if(!child||child instanceof HTMLElement&&!visible(child))return false
    node=child
  }
  if(node!==label.host||label.last>label.host.childNodes.length)return false
  if(label.control&&(label.control.input.parentElement!==label.host||!sameChecked(label.control.input,label.control.checked)))return false
  for(let i=0;i<label.nodes.length;i++)if(label.host.childNodes[label.first+i]!==label.nodes[i])return false
  return label.parts.every(p=>p.node.parentElement===label.host&&p.node.data===p.data)
}
function labelAt(map:StructuredSelectionMap,offset:number){
  if(!boundary(map.source,offset))return
  const label=map.labels.find(b=>b.kind!=='heading'&&offset>=b.start&&offset<=b.start+b.text.length)
  return label&&current(map,label)?label:undefined
}
function fromDisplay(map:StructuredSelectionMap,b:Label,display:number){
  if(b.sentinel){
    if(display!==0&&display!==1)return
    return b.start
  }
  if(display<b.skip||display>b.skip+b.text.length)return
  const offset=b.start+display-b.skip
  return boundary(map.source,offset)?offset:undefined
}
export function structuredPointOffset(map:StructuredSelectionMap,node:Node,offset:number):number|undefined{
  if(!Number.isSafeInteger(offset)||offset<0)return
  for(const b of map.labels){
    if(b.kind==='heading')continue
    if(node===b.host){
      if(!current(map,b)||offset<b.first||offset>b.last)return
      let chars=0
      for(let i=b.first;i<offset;i++){const n=b.host.childNodes[i];if(n instanceof Text)chars+=n.length}
      return fromDisplay(map,b,chars)
    }
    const p=b.parts.find(p=>p.node===node)
    if(p)return current(map,b)&&offset<=p.data.length?fromDisplay(map,b,p.from+offset):undefined
  }
}
export function structuredSourcePoint(map:StructuredSelectionMap,offset:number):Point|undefined{
  const b=labelAt(map,offset)
  if(!b)return
  const display=b.sentinel?b.display.length:b.skip+offset-b.start
  for(const p of b.parts)if(display>=p.from&&display<=p.from+p.data.length)
    return {node:p.node,offset:display-p.from}
  if(display===0&&!b.parts.length&&!b.text&&b.skip===0)return {node:b.host,offset:b.last}
}
export function structuredSelectionAllowed(map:StructuredSelectionMap,anchor:number,focus:number):boolean{
  // Deliberately conservative: a multi-item/cross-block range can include
  // nonselectable marker/checkbox or structural boundaries. Prove only
  // both ends of the same direct label/ordinary paragraph in this phase.
  const a=labelAt(map,anchor),b=labelAt(map,focus)
  return !!a&&a===b
}

export function structuredListSelectionAllowed(map:StructuredSelectionMap,anchor:number,focus:number):boolean{
  const a=labelAt(map,anchor),b=labelAt(map,focus)
  return a?.kind==='list'&&a===b
}
