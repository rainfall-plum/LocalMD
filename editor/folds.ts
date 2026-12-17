// Source format: an ordinary unordered-list item starting with the exact inline
// code token `lmd:toggle`, a nonempty title, and at least one child list.
// Native editing nodes are never replaced; controls live outside contenteditable.
import type { Mode } from './Editor'
const marker='lmd:toggle'
const scrub=(s:string)=>s.replace(/\u200b/g,'')
export const foldTemplate='- `lmd:toggle` 折叠标题\n  - 子项'
export const foldTool={name:'lmd-fold',tip:'插入折叠列表',tipPosition:'n',
  icon:'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m3 5 4 4-4 4M10 7h11M10 12h8M10 17h11"/></svg>'}
type Entry={li:HTMLElement;token:HTMLElement;title:string;anchor:Text;bodies:HTMLElement[];key:string;button:HTMLButtonElement}
function parse(li:HTMLElement){
  if(li.parentElement?.tagName!=='UL'||li.classList.contains('vditor-task'))return
  const all=Array.from(li.children) as HTMLElement[]
  const bodyStart=all.findIndex(e=>e.matches('ol,ul'))
  if(bodyStart<0)return
  const head=li.firstElementChild?.tagName==='P'?li.firstElementChild as HTMLElement:li
  const first=Array.from(head.childNodes).find(n=>n.nodeType!==Node.TEXT_NODE||scrub(n.textContent||'').trim()!=='')
  if(!(first instanceof HTMLElement))return
  const code=first.matches('code')?first:first.matches('span[data-type="code"]')?first.querySelector(':scope > code'):null
  if(!code||scrub(code.textContent??'')!==marker)return
  const pieces:Node[]=[]
  for(let n=first.nextSibling;n;n=n.nextSibling){if(n===all[bodyStart] || (n instanceof HTMLElement && n.matches('p,ol,ul,pre,blockquote,table,h1,h2,h3,h4,h5,h6,div')))break;pieces.push(n)}
  const raw=scrub(pieces.map(n=>n.textContent??'').join(''))
  if(!/^\s+\S/u.test(raw))return
  let anchor:Text|undefined
  for(const n of pieces){
    const it=document.createTreeWalker(n,NodeFilter.SHOW_TEXT)
    let t:Node|null=n.nodeType===Node.TEXT_NODE?n:it.nextNode()
    while(t){if(scrub(t.textContent||'').trim()){anchor=t as Text;break};t=it.nextNode()}
    if(anchor)break
  }
  if(!anchor)return
  const bodies=head===li?all.slice(bodyStart):all.filter(el=>el!==head)
  return {li,token:first,title:raw.trim(),anchor,bodies}
}
export function installFolds(root:HTMLElement,mode:()=>Mode){
  const layer=document.createElement('div');layer.id='lmd-fold-controls';document.body.append(layer)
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
      const b=r.getBoundingClientRect(),y=b.top+(b.height-24)/2,x=b.left-25
      const visible=b.height>0&&y>=minY-1&&y+24<=maxY+1&&x>=region.left&&x+24<region.right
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
  // insertMD may leave the newly inserted block below the visible edit pane.
  // On an explicit insert only, reveal it and select its editable title.
  function insert(run:()=>void){
    const p=pane()
    if(mode()==='sv'||!p){run();return}
    const old=new Set<Element>(p.querySelectorAll('li'))
    run()
    requestAnimationFrame(()=>{
      if(!p.isConnected)return
      const selection=getSelection()
      const here=selection?.focusNode
      const anchor=here instanceof Element?here:here?.parentElement
      const nearby=anchor?.closest('li')
      const candidates=Array.from(p.querySelectorAll<HTMLElement>('ul > li')).filter(li=>!old.has(li))
      const hits=candidates.map(parse).filter((row):row is NonNullable<typeof row>=>row?.title==='折叠标题')
      const selected=hits.find(row=>nearby && (row.li===nearby||row.li.contains(nearby)))??hits.at(-1)
      if(!selected)return
      p.focus({preventScroll:true})
      const start=selected.anchor.data.indexOf('折叠标题')
      if(selection&&start>=0){const range=document.createRange();range.setStart(selected.anchor,start);range.setEnd(selected.anchor,start+'折叠标题'.length);selection.removeAllRanges();selection.addRange(range)}
      selected.li.scrollIntoView({block:'nearest',behavior:'instant'});schedule()
    })
  }
  return {insert,reset(){closed.clear();schedule()}}
}
