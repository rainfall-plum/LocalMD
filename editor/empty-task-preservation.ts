// A task with an explicitly authored separator but no label is lost by Lute
// at both Markdown projection and the rich DOM spin/serializer. Only prove
// the exact task on disposable input/output copies. No witness text ever
// belongs to the live editor, a Markdown return value, or a pasted fragment.
export const emptyTaskSourceAttr='data-localmd-empty-task-source'
type Spelling={marker:' '|'x'|'X';separator:string}
type Projection={value:string;unsafe:boolean}
type Mode='wysiwyg'|'ir'|'html'
type Candidate=Spelling&{token:string}
const SOURCE_BUDGET=1048576, MARKUP_BUDGET=16*1024*1024, ITEM_BUDGET=512, SEPARATOR_BUDGET=256
const potentialTail=/\[[ xX]\][ \t]+(?:\r?\n|$)/
const tail=/\[([ xX])\]([ \t]+)$/
const listMarker=/^(?:[-+*]|\d{1,9}[.)])[ \t]+$/
const taskClass='vditor-task',doneClass='vditor-task--done'
const decodeSpelling=(li:Element):Spelling|undefined=>{
  const m=/^([ xX]):([st]{1,256})$/.exec(li.getAttribute(emptyTaskSourceAttr)||'')
  return m?{marker:m[1] as Spelling['marker'],separator:m[2].replaceAll('s',' ').replaceAll('t','\t')}:undefined
}
const encodeSpelling=(s:Spelling)=>s.marker+':'+s.separator.replaceAll(' ','s').replaceAll('\t','t')
function checkSpelling(s:Spelling,checked:boolean):Spelling{return {marker:checked?s.marker==='x'?'x':'X':' ',separator:s.separator}}
function literalPrefix(prefix:string){
  // Walk quote/indent prefixes once; never guess inside an inline escape or
  // treat a repeated whitespace/quote expression as a syntax parser.
  let i=0
  while(i<prefix.length){
    while(prefix[i]===' '||prefix[i]==='\t')i++
    if(prefix[i]!=='>')break
    i++
  }
  return listMarker.test(prefix.slice(i))
}
function tailAt(line:string){
  const end=line.endsWith('\r')?line.length-1:line.length
  const m=tail.exec(line.slice(0,end))
  return m&&literalPrefix(line.slice(0,m.index))?{end,marker:m[1] as Spelling['marker'],separator:m[2]}:undefined
}
export function explicitEmptyTaskRows(value:string):boolean{
  if(!potentialTail.test(value))return false
  // A cheap, bounded-allocation scan even when syntax-looking text lives in
  // a long opaque block. The second Lute projection is reserved for actual
  // lexical candidates and the source budget below.
  let start=0
  while(start<=value.length){
    const lf=value.indexOf('\n',start),end=lf<0?value.length:lf
    if(tailAt(value.slice(start,end)))return true
    if(lf<0)break
    start=lf+1
  }
  return false
}
export function singleExplicitEmptyTask(value:string):boolean{
  return !/[\r\n]/.test(value)&&!!tailAt(value.replace(/^\ufeff/, ''))
}
const template=(html:string)=>{const t=document.createElement('template');t.innerHTML=html;return t}
const sameTree=(a:DocumentFragment,b:DocumentFragment)=>a.isEqualNode(b)
function prefixFor(input:string){
  let prefix:string
  do{prefix='LMDEMPTYTASK'+crypto.randomUUID().replaceAll('-','').toUpperCase()+'N'}while(input.includes(prefix))
  return prefix
}
function home(li:Element,pane?:HTMLElement){
  const opaque=li.closest('pre,code,[data-type="html-block"],[data-type="html-inline"]')
  if(!li.classList.contains(taskClass)||!li.matches('li')||opaque&&opaque!==pane)return
  const p=li.firstElementChild
  const host=p?.tagName==='P'?p:li
  const cb=Array.from(host.children).find(e=>e.matches('input[type="checkbox"]')) as HTMLInputElement|undefined
  if(!cb||cb.parentElement!==host||cb.closest('li')!==li)return
  // A genuine primary task has no other label element before its input. A
  // Vditor undo bookmark may transiently insert a WBR at the native caret.
  for(let n=cb.previousSibling;n;n=n.previousSibling){
    if(n instanceof Element&&!n.matches('wbr'))return
    if(n instanceof Text&&n.data!=='')return
  }
  return {host,cb}
}
function labelNodes(host:Element,cb:HTMLInputElement){
  const nodes:Node[]=[]
  for(let n=cb.nextSibling;n;n=n.nextSibling){
    if(host.tagName==='LI'&&n instanceof Element&&n.matches('ul,ol,p,blockquote,pre,table,div,hr,h1,h2,h3,h4,h5,h6,details'))break
    nodes.push(n)
  }
  return nodes
}
/** A single marked projection for all explicit-tail candidates. The original
 * sanitized projection remains the output authority. Reversing the witness
 * on a detached clone must reproduce that complete DOM, including duplicate
 * literal rows, opaque code and all nested structure, before any promotion. */
export function projectEmptyTasks(source:string,project:(s:string)=>string,clean:(s:string)=>string,mode:Mode):Projection{
  const value=clean(project(source))
  if(!explicitEmptyTaskRows(source))return {value,unsafe:false}
  if(source.length>SOURCE_BUDGET)return {value,unsafe:true}
  const origin=template(value),prefix=prefixFor(source+value+(origin.content.textContent??'')),candidates:Candidate[]=[]
  const lines=source.split('\n')
  for(let i=0;i<lines.length;i++){
    const at=tailAt(lines[i]);if(!at)continue
    if(candidates.length>=ITEM_BUDGET||at.separator.length>SEPARATOR_BUDGET)return {value,unsafe:true}
    const token=prefix+candidates.length+'Z'
    candidates.push({marker:at.marker,separator:at.separator,token})
    lines[i]=lines[i].slice(0,at.end)+token+lines[i].slice(at.end)
  }
  if(!candidates.length)return {value,unsafe:false}
  try{
    const original=origin,marked=template(clean(project(lines.join('\n'))))
    const before=Array.from(original.content.querySelectorAll('li')),after=Array.from(marked.content.querySelectorAll('li'))
    const tokens=new Map(candidates.map(c=>[c.token,c])),uses=new Map<string,number>()
    const pattern=new RegExp(prefix+'\\d+Z','g'),atLabel=new RegExp('^ ('+prefix+'\\d+Z)')
    for(const m of marked.innerHTML.matchAll(pattern))uses.set(m[0],(uses.get(m[0])||0)+1)
    if(candidates.some(c=>!uses.has(c.token)))return {value,unsafe:true}
    const promotions:{index:number;spelling:Spelling;cb:HTMLInputElement;classes:string[];loose:boolean;following:string}[]=[]
    const recognized=new Set<string>()
    for(let i=0;i<after.length;i++){
      const li=after[i],h=home(li);if(!h)continue
      const next=h.cb.nextSibling
      if(!(next instanceof Text))continue
      const match=atLabel.exec(next.data)
      const c=match&&tokens.get(match[1]);if(!c||uses.get(c.token)!==1)continue
      if(h.cb.hasAttribute('checked')!==(c.marker!==' '))continue
      const following=mode==='html'&&next.data===' '+c.token+'\n'?'\n':''
      if(next.data===' '+c.token+following&&labelNodes(h.host,h.cb).length===1){
        // For an exact real checkbox/label, save just the native marker shape.
        // Demote the witness back to its source literal to establish identity.
        const classes=[taskClass,...(li.classList.contains(doneClass)?[doneClass]:[])]
        promotions.push({index:i,spelling:c,cb:h.cb.cloneNode(true) as HTMLInputElement,classes,loose:h.host!==li,following})
        h.cb.remove();next.data='['+c.marker+']'+following
        li.classList.remove(...classes);if(!li.className)li.removeAttribute('class')
        recognized.add(c.token)
      }else{
        // An explicit-looking row with lazily continued text can ALREADY be
        // a legal nonempty task. Do not turn that task into a blank one.
        const old=before[i]&&home(before[i]),oldText=old?.cb.nextSibling
        if(old&&old.cb.hasAttribute('checked')===h.cb.hasAttribute('checked')&&oldText instanceof Text){
          const stripped=next.data.replace(c.token+'\n','').replace(c.token,'')
          if(oldText.data===stripped){next.data=stripped;recognized.add(c.token)}
        }
      }
    }
    // Negative controls may occur twice in a code preview/source. Removing
    // their synthetic letters on the witness alone must not alter structure.
    const walker=document.createTreeWalker(marked.content,NodeFilter.SHOW_TEXT)
    let opaqueOrLiteral=true
    for(let n=walker.nextNode();n;n=walker.nextNode()){
      const text=n as Text
      for(const m of text.data.matchAll(pattern)){
        const li=text.parentElement?.closest('li')
        if(li&&!text.parentElement?.closest('code,pre,[data-type="html-block"],[data-type="html-inline"]')&&
           !recognized.has(m[0]))opaqueOrLiteral=false
      }
      text.data=text.data.replace(pattern,'')
    }
    for(const el of marked.content.querySelectorAll('*')){
      for(const name of el.getAttributeNames()){
        const v=el.getAttribute(name)!
        if(v.includes(prefix))el.setAttribute(name,v.replace(pattern,''))
      }
    }
    if(!promotions.length){
      // No actual new checkbox: opaque/escaped examples remain their original
      // projection. An unverified task-looking LI must use the source mode.
      return {value,unsafe:!opaqueOrLiteral}
    }
    if(!opaqueOrLiteral||before.length!==after.length||!sameTree(original.content,marked.content))return {value,unsafe:true}
    for(const p of promotions){
      const li=before[p.index],host=p.loose?li.firstElementChild:li
      if(!host||!(host.firstChild instanceof Text)||host.firstChild.data!=='['+p.spelling.marker+']'+p.following||li.classList.contains(taskClass))return {value,unsafe:true}
    }
    for(const p of promotions){
      const li=before[p.index],host=(p.loose?li.firstElementChild:li)!
      host.firstChild!.replaceWith(p.cb,document.createTextNode(' '+p.following))
      li.classList.add(...p.classes)
      if(mode!=='html')li.setAttribute(emptyTaskSourceAttr,encodeSpelling(p.spelling))
    }
    return {value:original.innerHTML,unsafe:false}
  }catch{return {value,unsafe:true}}
}

type NativeWitness=Spelling&{token:string;checked:boolean;empty:boolean;carry:boolean;text:string}
type Marked={html:string;prefix:string;rows:NativeWitness[];unsafe:boolean}
// Ordinary documents and populated tasks have no extra detached DOM parse.
// A native empty label has an INPUT followed immediately by whitespace, a
// bookmark or a block boundary, never by user label text.
const maybeNative=/<input\b[^>]*>[ \t\r\n]*(?=<(?:\/(?:li|p)\b|wbr\b|br\b|ul\b|ol\b|blockquote\b|pre\b|table\b|div\b|p\b)|$)/i
function makeNativeWitness(markup:string):Marked|undefined{
  if(!markup.includes(taskClass)||!markup.includes(emptyTaskSourceAttr)&&!maybeNative.test(markup))return
  if(markup.length>MARKUP_BUDGET)return {html:markup,prefix:'',rows:[],unsafe:true}
  const t=template(markup),prefix=prefixFor(markup+(t.content.textContent??'')),rows:NativeWitness[]=[]
  for(const li of t.content.querySelectorAll('li.'+taskClass)){
    const h=home(li),meta=decodeSpelling(li)
    li.removeAttribute(emptyTaskSourceAttr)
    if(!h)continue
    const parts=labelNodes(h.host,h.cb)
    // Existing nonempty task labels continue through the original serializer.
    // Preserve source spelling on a former empty task while its label stays
    // plain text. Never introduce a witness into a formatted inline run.
    const text=parts.map(n=>n instanceof Text?n.data:'').join('')
    if(parts.some(n=>!(n instanceof Text)&&!(n instanceof Element&&n.matches('wbr')))){
      // A truly blank checkbox followed by an unclassified break is not a
      // nonempty task. Do not silently pass its lossy serialization through.
      if(/^[ \t]*$/.test(text)&&parts.every(n=>n instanceof Text||n instanceof Element&&n.matches('wbr,br')))return {html:markup,prefix,rows:[],unsafe:true}
      continue
    }
    const empty=/^[ \t]*$/.test(text)
    const carry=!!meta&&(empty||/^ [\p{L}\p{M}\p{N}\p{Extended_Pictographic}\u200d\ufe0f .,!?;: -]+$/u.test(text))
    if(!empty&&!carry)continue
    if(rows.length>=ITEM_BUDGET||text.length>SOURCE_BUDGET)return {html:markup,prefix,rows:[],unsafe:true}
    const checked=h.cb.hasAttribute('checked'),spelling=checkSpelling(meta??{marker:checked?'X':' ',separator:' '},checked)
    const extras=empty?text.replace(/^ /,''):''
    if(extras){if(spelling.separator.length+extras.length>SEPARATOR_BUDGET)return {html:markup,prefix,rows:[],unsafe:true};spelling.separator+=extras}
    const token=prefix+rows.length+'Z'
    // Keep the caret WBR/order in the disposable copy. Consolidate empty
    // separator text only; authored label characters are never trimmed.
    if(empty){for(const n of parts)if(n instanceof Text)n.remove();h.cb.after(document.createTextNode(' '+token))}
    else{
      const first=parts.find(n=>n instanceof Text) as Text|undefined
      if(!first?.data.startsWith(' '))return {html:markup,prefix,rows:[],unsafe:true}
      first.insertData(1,token)
    }
    rows.push({...spelling,token,checked,empty,carry,text:empty?' ':text})
  }
  if(!rows.length)return
  return {html:t.innerHTML,prefix,rows,unsafe:false}
}
function tokenPositions(text:string,prefix:string){
  const result=new Map<string,number>()
  for(const m of text.matchAll(new RegExp(prefix+'\\d+Z','g')))result.set(m[0],result.has(m[0])?-1:m.index!)
  return result
}
function verifiedMarkdown(output:string,w:Marked):string|undefined{
  const edits:{start:number;end:number;value:string}[]=[],positions=tokenPositions(output,w.prefix)
  for(const r of w.rows){
    const at=positions.get(r.token);if(at===undefined||at<0)return
    const from=output.lastIndexOf('\n',at-1)+1
    const before=output.slice(from,at),m=/\[([ xX])\][ \t]+$/.exec(before)
    if(!m||!literalPrefix(before.slice(0,m.index))||(m[1]!==' ')!==r.checked)return
    if(r.empty&&!/^(?:[ \t]*\r?\n|[ \t]*$)/.test(output.slice(at+r.token.length)))return
    edits.push({start:from+m.index,end:at+r.token.length,value:'['+r.marker+']'+r.separator})
  }
  edits.sort((a,b)=>a.start-b.start)
  const chunks:string[]=[];let cursor=0
  for(const e of edits){if(e.start<cursor)return;chunks.push(output.slice(cursor,e.start),e.value);cursor=e.end}
  chunks.push(output.slice(cursor));const value=chunks.join('')
  return value.includes(w.prefix)?undefined:value
}
export function serializeEmptyTasks(markup:string,serialize:(s:string)=>string):Projection{
  const w=makeNativeWitness(markup)
  if(!w)return {value:serialize(markup),unsafe:false}
  if(!w.unsafe){
    const value=verifiedMarkdown(serialize(w.html),w)
    if(value!==undefined)return {value,unsafe:false}
  }
  // Never emit a half-restored witness. The caller must protect the source.
  return {value:serialize(markup),unsafe:true}
}
export function spinEmptyTasks(markup:string,spin:(s:string)=>string,cleanFallback:(s:string)=>string):Projection{
  const w=makeNativeWitness(markup)
  if(!w)return {value:spin(markup),unsafe:false}
  if(!w.unsafe){
    const out=spin(w.html),t=template(out),tokens=new Map(w.rows.map(r=>[r.token,r])),seen=new Set<string>(),positions=tokenPositions(out,w.prefix)
    const pattern=new RegExp('^ ('+w.prefix+'\\d+Z)')
    let valid=true
    for(const li of t.content.querySelectorAll('li.'+taskClass)){
      const h=home(li),n=h?.cb.nextSibling,m=n instanceof Text&&pattern.exec(n.data)
      if(!h||!(n instanceof Text)||!m)continue
      const r=tokens.get(m[1])
      if(!r||seen.has(r.token)||(positions.get(r.token)??-1)<0||h.cb.hasAttribute('checked')!==r.checked){valid=false;break}
      // A spin of the synthetic empty label must still be one native task.
      // For a plain filled label, ensure the letters are exactly unchanged.
      n.data=n.data.replace(r.token,'')
      const label=labelNodes(h.host,h.cb).map(p=>p instanceof Text?p.data:p instanceof Element&&p.matches('wbr')?'':'\\0').join('')
      if(label!==r.text){valid=false;break}
      li.setAttribute(emptyTaskSourceAttr,encodeSpelling(r))
      seen.add(r.token)
    }
    if(valid&&seen.size===w.rows.length&&!t.innerHTML.includes(w.prefix))return {value:t.innerHTML,unsafe:false}
  }
  // Keep the real task DOM rather than let a failed spin erase its checkbox.
  // The returned value is independently sanitized by the supplied fallback.
  return {value:cleanFallback(markup),unsafe:true}
}

// Vditor's copy strips all trailing whitespace with trim(), including the
// explicit separator on the last fully selected native empty task. Preserve
// that separator only when the detached selection still owns the checkbox.
export function trimEmptyTaskClipboard(value:string,markup:string):string{
  let at=value.length
  while(at&&value[at-1]==='\n'){at--;if(at&&value[at-1]==='\r')at--}
  const end=value.slice(0,at)
  const last=end.slice(end.lastIndexOf('\n')+1),candidate=tailAt(last)
  if(!candidate||!markup.includes(taskClass)||!maybeNative.test(markup))return value.trim()
  const t=template(markup),li=Array.from(t.content.querySelectorAll('li')).at(-1)
  const h=li&&home(li)
  if(!li||!h||h.cb.hasAttribute('checked')!==(candidate.marker!==' ')||
    labelNodes(h.host,h.cb).some(n=>n instanceof Text?!/^[ \t]*$/.test(n.data):!(n instanceof Element&&n.matches('wbr'))))return value.trim()
  // All later siblings of this item/container must be inert end placeholders.
  for(let e:Node|null=li;e&&e!==t.content;e=e.parentNode)
    for(let n=e.nextSibling;n;n=n.nextSibling)
      if(n instanceof Text?/[^ \t\r\n]/.test(n.data):!(n instanceof Element&&n.matches('wbr,br')))return value.trim()
  return end.trimStart()
}

// The upstream whitespace fast path calls input(getMarkdown) and returns,
// skipping history when a *full* native task label becomes empty. Capture
// the actual primary checkbox and deletion range before the browser edits;
// its ordinary selection/mutation still owns this event.
export type EmptyTaskClearWitness=Readonly<{pane:HTMLElement;li:Element;cb:HTMLInputElement;inputType:string}>
export function captureEmptyTaskClear(pane:HTMLElement,event:InputEvent):EmptyTaskClearWitness|undefined{
  if(!event.isTrusted||event.isComposing||!pane.isContentEditable||event.target!==pane||
    !['deleteContentBackward','deleteContentForward'].includes(event.inputType))return
  const selection=pane.ownerDocument.getSelection()
  if(!selection||selection.rangeCount!==1)return
  let r=selection.getRangeAt(0)
  if(r.collapsed){
    const ranges=event.getTargetRanges()
    if(ranges.length!==1)return
    const target=ranges[0];r=pane.ownerDocument.createRange()
    try{r.setStart(target.startContainer,target.startOffset);r.setEnd(target.endContainer,target.endOffset)}catch{return}
  }
  if(r.collapsed||!pane.contains(r.startContainer)||!pane.contains(r.endContainer))return
  const elem=(n:Node)=>n instanceof Element?n:n.parentElement
  const li=elem(r.startContainer)?.closest('li'),end=elem(r.endContainer)?.closest('li')
  if(!li||li!==end||li.closest('[data-lmd-fold="closed"]'))return
  const h=home(li,pane)
  if(!h||!h.host.contains(r.startContainer)||!h.host.contains(r.endContainer))return
  const parts=labelNodes(h.host,h.cb)
  if(parts.some(n=>n instanceof Element&&n.matches('img,br,math,svg')))return
  // In one actual label Text, the selected UTF-16 length is exact without
  // reading or joining the full label. The witness below accepts only all
  // label text, or that text minus one leading separator. In this strict
  // partial case neither is possible; keep every other range on its proof.
  const node=r.startContainer
  if(node===r.endContainer&&node instanceof Text&&parts.some(n=>n===node||n.contains(node))&&
    r.endOffset-r.startOffset<node.length-1)return
  const text=parts.map(n=>n.textContent||'').join(''),selected=r.toString()
  if(!/\S/.test(text)||selected!==text&&selected!==text.replace(/^ /,'')||r.cloneContents().querySelector('input,ul,ol,pre,table'))return
  return {pane,li,cb:h.cb,inputType:event.inputType}
}
export function nativeTaskIsCleared(w:EmptyTaskClearWitness):boolean{
  if(!w.li.isConnected||!w.pane.contains(w.li)||!w.cb.isConnected)return false
  const h=home(w.li,w.pane)
  return !!h&&h.cb===w.cb&&labelNodes(h.host,h.cb).every(n=>n instanceof Text?/^[ \t]*$/.test(n.data):n instanceof Element&&n.matches('wbr,br'))
}
