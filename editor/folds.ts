// Source format: an ordinary unordered-list item starting with the exact inline
// code token `lmd:toggle`, a nonempty title, and at least one child block.
// Native editing nodes are never replaced; controls live outside contenteditable.
import type Vditor from 'vditor'
import type { Mode } from './Editor'
import { bindFoldEditing } from './fold-editing'
import { linkUnique, linkIdenticalPresentation } from './fold-identity'
const marker='lmd:toggle'
// Outside the editable text: JS placement and CSS hit area use the same size.
// The native list action strip needs the actual external disclosure hit box.
const disclosureByItem=new WeakMap<HTMLElement,HTMLButtonElement>()
export const foldDisclosureFor=(li:HTMLElement)=>disclosureByItem.get(li)
const foldTargetSize=28
const scrub=(s:string)=>s.replace(/\u200b/g,'')
export const foldTemplate='- `lmd:toggle` 折叠标题\n  - 子项'
export const foldTool={name:'lmd-fold',tip:'插入折叠列表',tipPosition:'n'}
type Entry={li:HTMLElement;head:HTMLElement;token:HTMLElement;title:string;anchor:Text;bodies:HTMLElement[];key:string;parentKey:string;hint:string;button:HTMLButtonElement}
function parse(li:HTMLElement){
  if(li.parentElement?.tagName!=='UL'||li.classList.contains('vditor-task'))return
  const all=Array.from(li.children) as HTMLElement[]
  const block='p,h1,h2,h3,h4,h5,h6,ol,ul,pre,blockquote,table,div,hr'
  const head=li.firstElementChild?.matches('p,h1,h2,h3,h4,h5,h6')?li.firstElementChild as HTMLElement:li
  const bodyStart=head===li?all.findIndex(e=>e.matches(block)):1
  if(bodyStart<0||bodyStart>=all.length)return
  const first=Array.from(head.childNodes).find(n=>!(n instanceof Element&&n.matches('[data-type=heading-marker],wbr'))&&(n.nodeType!==Node.TEXT_NODE||scrub(n.textContent||'').trim()!==''))
  if(!(first instanceof HTMLElement))return
  const code=first.matches('code')?first:first.matches('span[data-type="code"]')?first.querySelector(':scope > code'):null
  if(!code||scrub(code.textContent??'')!==marker)return
  const pieces:Node[]=[]
  for(let n=first.nextSibling;n;n=n.nextSibling){if(n===all[bodyStart] || (n instanceof HTMLElement && n.matches(block)))break;pieces.push(n)}
  function visibleText(n:Node):string {
    if(n instanceof Element&&n.classList.contains('vditor-ir__marker'))return ''
    if(n.nodeType===Node.TEXT_NODE)return n.textContent??''
    return Array.from(n.childNodes).map(visibleText).join('')
  }
  const raw=scrub(pieces.map(visibleText).join(''))
  if(!/^\s+\S/u.test(raw))return
  let anchor:Text|undefined
  for(const n of pieces){
    const it=document.createTreeWalker(n,NodeFilter.SHOW_TEXT)
    let t:Node|null=n.nodeType===Node.TEXT_NODE?n:it.nextNode()
    while(t){if(!t.parentElement?.closest('.vditor-ir__marker')&&scrub(t.textContent||'').trim()){anchor=t as Text;break};t=it.nextNode()}
    if(anchor)break
  }
  if(!anchor)return
  const bodies=head===li?all.slice(bodyStart):all.filter(el=>el!==head)
  return {li,head,token:first,title:raw.trim(),anchor,bodies}
}
export function foldedHeadingToken(heading:HTMLElement){
  const li=heading.parentElement
  if(li?.tagName!=='LI')return null
  const token=parse(li)?.token
  return token?.parentElement===heading?token:null
}

// Only endpoint ownership matters here: a selection with both endpoints
// outside a fold stays intact and continues through ordinary range guards.
export const foldBodyOwnsEndpoint=(bodies:readonly Pick<Node,'contains'>[],anchor:Node,focus:Node)=>
  bodies.some(body=>body.contains(anchor)||body.contains(focus))

export function installFolds(root:HTMLElement,mode:()=>Mode, edit:{enabled:()=>boolean;hint:(message:string)=>void;commit:(fn:()=>void)=>void;syncCaret:(pane:HTMLElement,range:Range)=>void}){
  const layer=document.createElement('div');layer.id='lmd-fold-controls';layer.style.setProperty('--fold-target-size',foldTargetSize+'px');document.body.append(layer)
  const closed=new Set<string>()
  let entries:Entry[]=[], frame=0,dirty=true,seq=0
  const buttons=new Map<string,HTMLButtonElement>(), byLi=new WeakMap<HTMLElement,Entry>()
  function pane(){return root.querySelector<HTMLElement>(document.documentElement.dataset.reading==='yes'||mode()==='sv'?'.vditor-preview > .vditor-reset':mode()==='ir'?'.vditor-ir > .vditor-reset':'.vditor-wysiwyg > .vditor-reset')}
  function setState(e:Entry,isClosed:boolean){
    const state=isClosed?'closed':'open'
    // A same-value attribute write still queues a MutationRecord and invalidates
    // the outline's visible-heading index. Only report a real change.
    if(e.li.dataset.lmdFold!==state)e.li.dataset.lmdFold=state
    e.button.setAttribute('aria-expanded',String(!isClosed))
    e.button.setAttribute('aria-label',(isClosed?'展开：':'折叠：')+e.title)
    e.button.title=(isClosed?'展开：':'折叠：')+e.title
  }
  // Closing is view-only, but a live or blur-saved range inside the hidden
  // body can be reactivated by Tab or an editor toolbar. Move both to the
  // proven visible title before hiding it; do not steal disclosure focus.
  // Only inspect this fold's direct bodies and title, not the document tree.
  function keepClosingCaretVisible(e:Entry){
    if(!edit.enabled())return true
    const p=pane(),s=p?.ownerDocument.getSelection()
    if(!p?.isContentEditable||!s||s.rangeCount!==1||!s.anchorNode||!s.focusNode||
      !p.contains(s.anchorNode)||!p.contains(s.focusNode)||!foldBodyOwnsEndpoint(e.bodies,s.anchorNode,s.focusNode))return true
    const anchor=e.anchor
    if(!anchor.isConnected||!p.contains(anchor)||!e.head.contains(anchor)||foldBodyOwnsEndpoint(e.bodies,anchor,anchor)||
      anchor.parentElement?.closest('li[data-lmd-fold=closed] > [data-lmd-fold-body]')){
      schedule();return false
    }
    const active=p.ownerDocument.activeElement,offset=anchor.length
    const range=s.getRangeAt(0)
    range.setStart(anchor,offset);range.collapse(true)
    if(s.anchorNode!==anchor||s.anchorOffset!==offset||!s.isCollapsed)s.collapse(anchor,offset)
    if(active===e.button&&p.ownerDocument.activeElement!==active)e.button.focus({preventScroll:true})
    if(s.anchorNode!==anchor||s.anchorOffset!==offset||!s.isCollapsed)return false
    edit.syncCaret(p,s.getRangeAt(0))
    return true
  }
  function activate(key:string,want?:boolean){
    const e=entries.find(row=>row.key===key);if(!e)return
    const next=want??!closed.has(key)
    if(next&&!closed.has(key)&&!keepClosingCaretVisible(e))return
    if(next)closed.add(key);else closed.delete(key)
    setState(e,next);schedule(false)
  }
  // Typing can replace an LI before the next animation frame decorates it.
  // Home must still find the visible title, not the hidden Markdown marker.
  // Only inspect this LI; normal text/list items never trigger a subtree scan.
  function titleAtCaret(li:HTMLElement){
    const row=byLi.get(li)
    if(row&&li.contains(row.anchor)&&row.head.contains(row.anchor)&&row.head.contains(row.token)&&row.bodies.every(body=>body.parentElement===li))return row
    const first=li.firstElementChild
    const head=first?.matches('p,h1,h2,h3,h4,h5,h6')?first:li
    let token=head.firstElementChild
    while(token?.matches('wbr,[data-type=heading-marker]'))token=token.nextElementSibling
    if(token?.matches('code,span[data-type=code]'))return parse(li)
  }
  const protectSelection=bindFoldEditing(root,{...edit,pane,lookup:li=>byLi.get(li),titleAtCaret,hasEntries:()=>entries.length>0,
    closed:()=>closed.size?entries.filter(row=>closed.has(row.key)):[], hasClosed:()=>closed.size>0,
    clearDecoration:row=>{const entry=byLi.get(row.li);if(entry)unmark(entry)},
    reveal:row=>{if(closed.delete(row.key)){const entry=byLi.get(row.li);if(entry)setState(entry,false);schedule(false)}}})
  function unmark(e:Entry){
    disclosureByItem.delete(e.li);delete e.li.dataset.lmdFold;delete e.token.dataset.lmdFoldToken
    for(const body of e.bodies){delete body.dataset.lmdFoldBody;if(body.dataset.lmdFoldViewId&&body.id===body.dataset.lmdFoldViewId)body.removeAttribute('id');delete body.dataset.lmdFoldViewId}
  }
  // Hints describe only a bounded beginning and end of each fold body;
  // never serialize the whole subtree on a typing or scrolling event.
  function hintFor(bodies:HTMLElement[]){
    function sample(root:Node,reverse:boolean){
      const parts:string[]=[];let n:Node|null=root,budget=56,remaining=112
      while(n&&budget--&&remaining){
        const el:Element|null=n instanceof Element?n:null
        const skip:boolean=!!el?.matches('.vditor-ir__marker:not(.vditor-ir__marker--pre), .vditor-ir__preview,.vditor-wysiwyg__preview,wbr')
        if(n.nodeType===Node.TEXT_NODE||el?.matches('img')){
          const text=scrub(n.textContent??'')||el?.getAttribute('alt')||''
          if(text){const piece=reverse?text.slice(-remaining):text.slice(0,remaining);parts.push(piece);remaining-=piece.length}
        }
        const child:Node|null=skip?null:(reverse?n.lastChild:n.firstChild)
        if(child){n=child;continue}
        while(n!==root&&!(reverse?n.previousSibling:n.nextSibling))n=n.parentNode!
        if(n===root)break
        n=reverse?n.previousSibling:n.nextSibling
      }
      return (reverse?parts.reverse():parts).join('').replace(/\s+/g,' ').trim()
    }
    const first=sample(bodies[0],false),last=sample(bodies.at(-1)!,true)
    return first||last?JSON.stringify([first,last]):''
  }
  let instance=0,lastSurface=''
  function scan(){
    const active=pane(),surface=mode()+':'+document.documentElement.dataset.reading
    type Row=NonNullable<ReturnType<typeof parse>>&{hint:string}
    const all:Row[]=[],parents=new Map<Element,Row>(),children=new Map<Row|undefined,Row[]>()
    if(active)for(const li of active.querySelectorAll<HTMLElement>('ul > li')){
      if(li.closest('pre code,[data-type^="html-"],.vditor-toc'))continue
      const v=parse(li);if(!v)continue
      let parent=li.parentElement?.closest('li');while(parent&&!parents.has(parent))parent=parent.parentElement?.closest('li')??null
      const row={...v,hint:hintFor(v.bodies)},owner=parent?parents.get(parent):undefined
      const group=children.get(owner)??[];group.push(row);children.set(owner,group)
      parents.set(li,row);all.push(row)
    }
    const changedSurface=surface!==lastSurface
    // During a surface change Vditor can briefly remove its old pane before
    // mounting the new one. Do not forget folded branches in that gap.
    if(changedSurface&&!all.length&&entries.length){for(const e of entries)e.button.hidden=true;return}
    lastSurface=surface
    const old=new Map(entries.map(e=>[e.li,e])),oldChildren=new Map<string,Entry[]>()
    for(const e of entries){const group=oldChildren.get(e.parentKey)??[];group.push(e);oldChildren.set(e.parentKey,group)}
    const matches=new Map<Row,Entry>(),used=new Set<Entry>()
    for(const row of all){const prev=old.get(row.li);if(prev){matches.set(row,prev);used.add(prev)}}
    const exact=(v:{title:string;hint:string})=>v.hint?JSON.stringify([v.title,v.hint]):undefined
    // A uniquely identifiable body can move to a different parent without
    // becoming a different fold. Remaining candidates match within siblings.
    linkUnique(entries,all,matches,used,exact)
    const assigned=new Map<Row,{key:string;parentKey:string}>(),queue=[{parent:undefined as Row|undefined,parentKey:''}]
    for(let i=0;i<queue.length;i++){
      const {parent,parentKey}=queue[i],group=children.get(parent)??[],prior=oldChildren.get(parentKey)??[]
      linkUnique(prior,group,matches,used,exact)
      // Renamed title: unchanged uniquely identifying body. Edited body:
      // unchanged uniquely identifying title. Never use occurrence alone.
      linkUnique(prior,group,matches,used,v=>v.hint||undefined)
      linkUnique(prior,group,matches,used,v=>v.title)
      if(changedSurface)linkIdenticalPresentation(prior,group,matches,used)
      for(const row of group){const key=matches.get(row)?.key??String(++instance);assigned.set(row,{key,parentKey})
        if(children.has(row))queue.push({parent:row,parentKey:key})
      }
    }
    const seen=new Set<string>(),rows:Entry[]=[]
    // Clear decorations from removed/replaced nodes before applying the new
    // annotations; a renderer can retain child blocks while replacing a li.
    for(const prev of entries){
      const row=parents.get(prev.li)
      if(!row||prev.token!==row.token||prev.bodies.length!==row.bodies.length||prev.bodies.some((b,i)=>b!==row.bodies[i])){unmark(prev);byLi.delete(prev.li)}
    }
    for(const v of all){
      const {key,parentKey}=assigned.get(v)!
      seen.add(key)
      let button=buttons.get(key)
      if(!button){
        button=document.createElement('button');button.type='button';button.className='lmd-disclosure';button.hidden=true
        button.addEventListener('click',()=>activate(key))
        button.addEventListener('keydown',ev=>{if(ev.key==='ArrowRight'||ev.key==='ArrowLeft'){ev.preventDefault();activate(key,ev.key==='ArrowLeft')}})
        layer.append(button);buttons.set(key,button)
      }
      v.token.dataset.lmdFoldToken=''
      for(const b of v.bodies){b.dataset.lmdFoldBody='';if(!b.id)b.dataset.lmdFoldViewId=b.id='lmd-disclosure-'+(++seq)}
      button.setAttribute('aria-controls',v.bodies.map(b=>b.id).join(' '))
      const entry={...v,button,key,parentKey};rows.push(entry);byLi.set(v.li,entry);disclosureByItem.set(v.li,button);setState(entry,closed.has(key))
    }
    for(const [key,b] of buttons)if(!seen.has(key)){b.remove();buttons.delete(key);closed.delete(key)}
    // Preserve keyboard traversal order when a fold was moved above another.
    for(let i=0;i<rows.length;i++)if(layer.children[i]!==rows[i].button)layer.insertBefore(rows[i].button,layer.children[i]??null)
    active?.toggleAttribute('data-lmd-has-folds',rows.length>0);entries=rows
  }
  function position(){
    if(!entries.length)return
    const p=pane();if(!p)return
    const v=p.closest('.vditor-content')?.getBoundingClientRect(),region=p.getBoundingClientRect()
    const minY=Math.max(0,v?.top??0,region.top), maxY=Math.min(innerHeight,v?.bottom??innerHeight,region.bottom)
    for(const e of entries){
      const r=document.createRange(),index=(e.anchor.data.match(/^[\s\u200b]*/u)?.[0].length??0)
      if(!e.anchor.isConnected||index>=e.anchor.length){e.button.hidden=true;continue}
      r.setStart(e.anchor,index);r.setEnd(e.anchor,index+1)
      const b=r.getBoundingClientRect(),y=b.top+(b.height-foldTargetSize)/2,x=b.left-foldTargetSize-2
      const visible=b.height>0&&y>=minY-1&&y+foldTargetSize<=maxY+1&&x>=region.left&&x+foldTargetSize<region.right
      e.button.hidden=!visible
      if(visible){e.button.style.left=x+'px';e.button.style.top=y+'px'}
    }
  }
  function schedule(rebuild=true){dirty=dirty||rebuild;if(!frame)frame=requestAnimationFrame(()=>{frame=0;if(dirty){dirty=false;scan()}position()})}
  const mutation=new MutationObserver(()=>schedule());mutation.observe(root,{subtree:true,childList:true,characterData:true})
  const appearance=new MutationObserver(()=>schedule());appearance.observe(document.documentElement,{attributes:true,attributeFilter:['data-mode','data-reading','data-width','data-toolbar']})
  const resize=new ResizeObserver(()=>schedule(false));resize.observe(root)
  addEventListener('scroll',()=>schedule(false),true);addEventListener('resize',()=>schedule(false));addEventListener('localmd:document-layout',()=>schedule(false))
  root.addEventListener('lmd-reveal',e=>{let li=e.target instanceof Element?e.target.closest<HTMLElement>('li'):null
    while(li){const row=byLi.get(li);if(row&&closed.delete(row.key))setState(row,false);li=li.parentElement?.closest('li')??null}schedule(false)})
  addEventListener('pagehide',()=>{mutation.disconnect();appearance.disconnect();resize.disconnect();cancelAnimationFrame(frame)})
  schedule()
  // Keep the caret in the editor on a pointer activation. A keyboard activation
  // uses the last selection stored by Vditor, not a selection in the toolbar.
  root.addEventListener('mousedown',ev=>{
    if(ev.target instanceof Element&&ev.target.closest('[data-type=lmd-fold]'))ev.preventDefault()
  },true)

  function focusTitle(row:{li:HTMLElement;head:HTMLElement;anchor:Text},p:HTMLElement,selectDefault=false){
    p.focus({preventScroll:true})
    const range=document.createRange(),selection=getSelection()
    const start=row.anchor.data.match(/^[\s\u200b]*/u)?.[0].length??0
    range.setStart(row.anchor,start)
    const length=selectDefault&&row.anchor.data.slice(start).startsWith('折叠标题')?'折叠标题'.length:0
    range.setEnd(row.anchor,start+length)
    selection?.removeAllRanges();selection?.addRange(range)
    row.li.scrollIntoView({block:'nearest',behavior:'instant'});schedule()
  }
  function decorateInsert(run:()=>void,p:HTMLElement){
    const old=new Set<Element>(p.querySelectorAll('li'))
    run()
    requestAnimationFrame(()=>{
      if(!p.isConnected)return
      const candidates=Array.from(p.querySelectorAll<HTMLElement>('ul > li')).filter(li=>!old.has(li))
      const chosen=candidates.map(parse).filter(row=>row?.title==='折叠标题').at(-1)
      if(chosen)focusTitle(chosen,p,true)
    })
  }
  function insert(editor:Vditor,read:()=>string,serialize:(markup:string)=>string,publish:()=>void){
    const v=editor.vditor
    const current=mode()
    const tip=()=>editor.tip('请把光标放在单个标题、段落或空行内再插入折叠列表',3200)
    function replace(start:number,end:number,mark:string,notes:string){
      const text=notes.slice(0,start)+mark+notes.slice(end)
      v.undo?.addToUndoStack(v);editor.setValue(text);publish()
      return text
    }
    const notes=read()
    if(current==='sv'){
      const area=v.sv!.element
      const start=area.selectionStart===0?0:notes.lastIndexOf('\n',area.selectionStart-1)+1
      const stop=notes.indexOf('\n',area.selectionStart)
      const end=stop===-1?notes.length:stop
      if(area.selectionEnd>end)return tip()
      const line=notes.slice(start,end)
      if(/^ {0,3}- (?:#{1,6} )?`lmd:toggle` /.test(line)){area.focus();return}
      const heading=line.match(/^(#{1,6})\s+(\S.*)$/)
      if(!heading&&line.trim()!=='')return tip()
      // Only convert a real top-level Markdown block. Counting fence-like
      // lines cannot distinguish nested code, indented text, math or HTML.
      // Probe the same parser the reader uses, only on an explicit command;
      // the probe is never inserted into the editor or its undo history.
      const token='LOCALMDFOLD'+crypto.randomUUID().replaceAll('-','')
      const render=(source:string)=>v.lute.Md2HTML(source)
      const probe=document.createElement('template')
      const replacement=heading?heading[1]+' '+token:'\n'+token+'\n'
      probe.innerHTML=render(notes.slice(0,start)+replacement+notes.slice(end))
      const tag=heading?'H'+heading[1].length:'P'
      const candidate=Array.from(probe.content.children).find(el=>el.tagName===tag&&el.textContent===token)
      if(!candidate)return tip()
      if(!heading){
        // An unindented marker inside a list item's code can exit the list.
        // Removing the probe must leave all original top-level blocks intact.
        candidate.remove()
        const original=document.createElement('template')
        original.innerHTML=render(notes)
        const elements=(node:ParentNode)=>Array.from(node.children,el=>el.outerHTML).join('\n')
        if(elements(probe.content)!==elements(original.content))return tip()
      }
      const title=heading?heading[2]:'折叠标题'
      const prefix=heading?'- '+heading[1]+' `lmd:toggle` ':'- `lmd:toggle` '
      const block=prefix+title+(heading?'\n\n':'\n')+'  - 子项'
      replace(start,end,block,notes)
      area.focus();area.setSelectionRange(start+prefix.length,start+prefix.length+title.length)
      return
    }
    const p=pane();if(!p)return
    const selection=getSelection()
    const live=selection?.rangeCount?selection.getRangeAt(0):null
    const range=live&&p.contains(live.commonAncestorContainer)?live:v[current]!.range
    if(!range||!p.contains(range.commonAncestorContainer))return tip()
    function block(node:Node){
      let b:Element|null=node instanceof Element?node:node.parentElement
      while(b?.parentElement&&b.parentElement!==p)b=b.parentElement
      return b?.parentElement===p?b:null
    }
    const target=block(range.startContainer)
    if(target!==block(range.endContainer))return tip()
    const closest=(range.startContainer instanceof Element?range.startContainer:range.startContainer.parentElement)?.closest<HTMLElement>('li[data-lmd-fold]')
    if(closest){
      const row=byLi.get(closest)
      if(row&&(row.head===closest||row.head.contains(range.startContainer))){
        if(closed.delete(row.key))setState(row,false)
        focusTitle(row,p);return
      }
    }
    if(!target||!target.matches('p,h1,h2,h3,h4,h5,h6'))return tip()
    if(target.matches('p')&&!scrub(target.textContent??'').trim()){
      if(!range.collapsed)return tip()
      decorateInsert(()=>editor.insertMD(foldTemplate),p);return
    }
    const index=Array.prototype.indexOf.call(p.children,target)
    const clone=p.cloneNode(true) as HTMLElement
    const placeholder=document.createElement('p'), sentinel='LOCALMDFOLD'+Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('').toUpperCase()
    placeholder.setAttribute('data-block','0');placeholder.textContent=sentinel;clone.children[index].replaceWith(placeholder)
    const parts=serialize(clone.innerHTML).split(sentinel)
    if(parts.length!==2)return tip()
    const before=parts[0].replace(/\n+$/,''),after=parts[1].replace(/^\n+/,'')
    if(!notes.startsWith(before)||!notes.endsWith(after)||before.length+after.length>notes.length)return tip()
    const fragment=notes.slice(before.length,notes.length-after.length)
    const one=fragment.match(/^(\n*)([^\n]+)(\n*)$/)
    if(!one)return tip()
    const sourceLine=one[2]
    const heading=sourceLine.match(/^(#{1,6})\s+(\S.*)$/)
    if(target.matches('h1,h2,h3,h4,h5,h6')&&!heading)return tip()
    const title=heading?heading[2]:sourceLine
    const prefix=heading?'- '+heading[1]+' `lmd:toggle` ':'- `lmd:toggle` '
    const insert=prefix+title+(heading?'\n\n':'\n')+'  - 子项'
    replace(before.length+one[1].length,notes.length-after.length-one[3].length,insert,notes)
    requestAnimationFrame(()=>{
      const converted=p.children[index]?.querySelector<HTMLElement>(':scope > li')
      const row=converted?parse(converted):null
      if(row)focusTitle(row,p)
    })
  }
  return {insert,protectSelection,reset(){closed.clear();schedule()}}
}

type Boundary={index:number;left:string;right:string;original:string[];canonical:string[]}
function lineParts(markdown:string){
  const rows:string[]=[],gaps:string[][]=[[]]
  for(const line of markdown.split('\n')){
    if(line.trim()==='')gaps.at(-1)!.push(line)
    else{rows.push(line);gaps.push([])}
  }
  return {rows,gaps}
}
// Only consider blank lines within a marked fold whose nonblank lines all
// survived Lute. The caller separately verifies equal rendered structure.
export function foldSpacing(original:string,canonical:string):Boundary[]{
  if(original===canonical||!original.includes(marker))return []
  const a=lineParts(original),b=lineParts(canonical)
  if(a.rows.length!==b.rows.length||a.rows.some((line,i)=>line!==b.rows[i]))return []
  let owner=-1, fence='',bullet=''
  const out:Boundary[]=[]
  for(let i=0;i<a.rows.length;i++){
    const line=a.rows[i],indent=line.match(/^ */)?.[0].length??0
    const mark=line.trimStart().match(/^(```+|~~~+)/)?.[0]??''
    if(owner>=0&&indent<=owner&&!fence&&!(indent===owner&&line.trimStart().startsWith(bullet+' ')))owner=-1
    const x=a.gaps[i],y=b.gaps[i]
    if(owner>=0&&i&&x.join('\n')+'|'+x.length!==y.join('\n')+'|'+y.length)out.push({index:i,left:a.rows[i-1],right:line,original:x,canonical:y})
    if(mark){
      if(fence&&mark[0]===fence[0]&&mark.length>=fence.length&&line.trim()===mark)fence=''
      else if(!fence)fence=mark
    }else if(!fence&&/^ *[-*+] (?:#{1,6} )?`lmd:toggle` +\S/u.test(line)&&owner<0){owner=indent;bullet=line.trimStart()[0]}
  }
  return out
}
export function restoreFoldSpacing(markdown:string,boundaries:Boundary[]){
  if(!boundaries.length)return markdown
  const {rows,gaps}=lineParts(markdown)
  for(const edge of boundaries){
    const exact=rows.reduce<number[]>((found,line,i)=>{if(i&&rows[i-1]===edge.left&&line===edge.right)found.push(i);return found},[])
    const i=exact.length===1?exact[0]:exact.includes(edge.index)?edge.index:exact.length===0&&(rows[edge.index]===edge.right||rows[edge.index-1]===edge.left)?edge.index:-1
    if(i>0&&i<rows.length&&gaps[i].length===edge.canonical.length&&gaps[i].every((line,j)=>line===edge.canonical[j]))gaps[i]=edge.original
  }
  return [...rows.flatMap((line,i)=>[...gaps[i],line]),...gaps.at(-1)!].join('\n')
}
