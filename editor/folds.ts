// Source format: an ordinary unordered-list item starting with the exact inline
// code token `lmd:toggle`, a nonempty title, and at least one child block.
// Native editing nodes are never replaced; controls live outside contenteditable.
import type Vditor from 'vditor'
import type { Mode } from './Editor'
const marker='lmd:toggle'
// Outside the editable text: JS placement and CSS hit area use the same size.
const foldTargetSize=28
const scrub=(s:string)=>s.replace(/\u200b/g,'')
export const foldTemplate='- `lmd:toggle` 折叠标题\n  - 子项'
export const foldTool={name:'lmd-fold',tip:'插入折叠列表',tipPosition:'n',
  icon:'<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 5v10l5.75-5z" fill="currentColor"/><path d="M11 4.5h6.5M11 10h6.5M11 15.5h6.5" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/></svg>'}
type Entry={li:HTMLElement;head:HTMLElement;token:HTMLElement;title:string;anchor:Text;bodies:HTMLElement[];key:string;button:HTMLButtonElement}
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

export function installFolds(root:HTMLElement,mode:()=>Mode){
  const layer=document.createElement('div');layer.id='lmd-fold-controls';layer.style.setProperty('--fold-target-size',foldTargetSize+'px');document.body.append(layer)
  const closed=new Set<string>()
  let entries:Entry[]=[], frame=0,dirty=true,seq=0
  const buttons=new Map<string,HTMLButtonElement>(), byLi=new WeakMap<HTMLElement,Entry>()
  function pane(){return root.querySelector<HTMLElement>(document.documentElement.dataset.reading==='yes'||mode()==='sv'?'.vditor-preview > .vditor-reset':mode()==='ir'?'.vditor-ir > .vditor-reset':'.vditor-wysiwyg > .vditor-reset')}
  function setState(e:Entry,isClosed:boolean){
    e.li.dataset.lmdFold=isClosed?'closed':'open'
    e.button.setAttribute('aria-expanded',String(!isClosed))
    e.button.setAttribute('aria-label',(isClosed?'展开：':'折叠：')+e.title)
    e.button.title=(isClosed?'展开：':'折叠：')+e.title
  }
  function activate(key:string,want?:boolean){
    const e=entries.find(row=>row.key===key);if(!e)return
    const next=want??!closed.has(key)
    if(next)closed.add(key);else closed.delete(key)
    setState(e,next);schedule(false)
  }
  function unmark(e:Entry){
    delete e.li.dataset.lmdFold;delete e.token.dataset.lmdFoldToken
    for(const body of e.bodies){delete body.dataset.lmdFoldBody;if(body.id.startsWith('lmd-disclosure-'))body.removeAttribute('id')}
  }
  function scan(){
    const active=pane(),seen=new Set<string>(),counts=new Map<string,number>(),parents=new Map<Element,string>()
    const old=new Map(entries.map(e=>[e.li,e]))
    const rows:Entry[]=[]
    if(active)for(const li of active.querySelectorAll<HTMLElement>('ul > li')){
      if(li.closest('pre code,[data-type^="html-"],.vditor-toc'))continue
      const v=parse(li);if(!v)continue
      let parent=li.parentElement?.closest('li');while(parent&&!parents.has(parent))parent=parent.parentElement?.closest('li')??null
      const base=JSON.stringify([parent?parents.get(parent):'',v.title])
      const n=counts.get(base)??0;counts.set(base,n+1)
      // Compact keys at each level; do not repeatedly escape ancestor strings.
      const key=(parent?parents.get(parent)+'/':'')+encodeURIComponent(v.title.replace(/[\uD800-\uDFFF]/gu,'�'))+'#'+n
      parents.set(li,key);seen.add(key)
      const prev=old.get(li);if(prev){old.delete(li);if(prev.token!==v.token||prev.bodies.length!==v.bodies.length||prev.bodies.some((b,i)=>b!==v.bodies[i]))unmark(prev)}
      let button=buttons.get(key)
      if(!button){
        button=document.createElement('button');button.type='button';button.className='lmd-disclosure';button.hidden=true
        button.addEventListener('click',()=>activate(key))
        button.addEventListener('keydown',ev=>{if(ev.key==='ArrowRight'||ev.key==='ArrowLeft'){ev.preventDefault();activate(key,ev.key==='ArrowLeft')}})
        layer.append(button);buttons.set(key,button)
      }
      v.token.dataset.lmdFoldToken=''
      for(const b of v.bodies){b.dataset.lmdFoldBody='';if(!b.id)b.id='lmd-disclosure-'+(++seq)}
      button.setAttribute('aria-controls',v.bodies.map(b=>b.id).join(' '))
      const entry={...v,button,key};rows.push(entry);byLi.set(li,entry);setState(entry,closed.has(key))
    }
    for(const e of old.values())unmark(e)
    for(const [key,b] of buttons)if(!seen.has(key)){b.remove();buttons.delete(key)}
    entries=rows
  }
  function position(){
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
  addEventListener('scroll',()=>schedule(false),true);addEventListener('resize',()=>schedule(false))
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
  return {insert,reset(){closed.clear();schedule()}}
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
