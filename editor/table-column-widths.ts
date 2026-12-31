import {minTableColumn as min,maxTableColumn as max,maxTableColumns,tableWidthKey,validWidths,type TableWidthMap} from '../src/table-widths'
type Witness={domain:string;seq:number;revision:number}
type Entry={table:HTMLTableElement;cells:HTMLTableCellElement[];key:string;signature:string}
type Target={entry:Entry;index:number}
const paneSelector=':is(.vditor-wysiwyg,.vditor-ir,.vditor-preview) > .vditor-reset'
const richPane='.vditor-wysiwyg > .vditor-reset,.vditor-ir > .vditor-reset'
const bounded=(n:number)=>Math.max(min,Math.min(max,Math.round(n)))
// Editor-only inline markers have no counterpart in ordinary HTML preview.
function label(cell:Element){
  const visit=(n:Node):string=>{
    if(n.nodeType===Node.TEXT_NODE)return n.textContent??''
    if(!(n instanceof Element)||n.matches('[class*="vditor-ir__marker"],[data-type="backslash"] > span:first-child'))return ''
    return Array.from(n.childNodes,visit).join('')
  }
  return visit(cell).replace(/[\u200b\ufeff]/g,'').trim()
}
function pathFor(node:Element,root:Element){
  const parts:string[]=[]
  for(let n:Element|null=node;n&&n!==root;n=n.parentElement){
    const p:Element|null=n.parentElement;if(!p||parts.length>40)return ''
    parts.unshift(n.tagName+':nth-child('+(Array.prototype.indexOf.call(p.children,n)+1)+')')
  }
  return '#editor > '+parts.join(' > ')
}
export type WidthAnchor={domain:string;epoch:number;native:object|null;stateId?:number}
type Direction='undo'|'redo'
type Step={anchor:WidthAnchor;key:string;before:number[]|null;after:number[]|null}
type Hooks={
  checkpoint:()=>WidthAnchor|undefined
  changed:(newBranch:boolean)=>void
  dispatch:(direction:Direction)=>void
}
type Request={id:number;step:Step;kind:'record'|Direction;branched:boolean;invalidated?:boolean}
const equalWidths=(a:number[]|null,b:number[]|null)=>a===b||!!a&&!!b&&a.length===b.length&&a.every((n,i)=>n===b[i])
function at(a:WidthAnchor,b:WidthAnchor){
  return a.domain===b.domain&&(!!a.native&&a.epoch===b.epoch&&a.native===b.native||
    a.stateId!==undefined&&a.stateId===b.stateId)
}
export function installTableWidths(root:HTMLElement,authority:()=>Witness|undefined,send:(data:object)=>void,hooks:Hooks){
  // Only widths + opaque source-history identities. No full Markdown, DOM,
  // content patches or fake/dummy Vditor transactions are retained.
  let undo:Step[]=[],redo:Step[]=[],deferred:Direction[]=[]
  let supported=false,load:'new'|'loading'|'ready'|'failed'='new',widths:TableWidthMap={},entries=new Map<HTMLTableElement,Entry>()
  let frame=0,generation=0,serial=0,request:Request|undefined,hover:Target|undefined
  let gesture:{target:Target;startX:number;initial:number[];next:number[];auth:Witness;pointer:number;moved:boolean;rule?:CSSStyleDeclaration;painted?:number}|undefined
  let sheet:HTMLStyleElement|undefined,preview:HTMLStyleElement|undefined,grip:HTMLButtonElement|undefined
  let dragFrame=0
  let geometry:{cell:Element;rect:DOMRect}|undefined,layoutDirty=true
  let tableAncestors=new WeakSet<Element>()
  const invalidateGeometry=()=>{geometry=undefined;layoutDirty=true}
  const hashes=new Map<string,Promise<string>>()
  function digest(signature:string){
    let pending=hashes.get(signature)
    if(!pending){
      if(hashes.size>=256)hashes.clear()
      pending=crypto.subtle.digest('SHA-256',new TextEncoder().encode(signature)).then(buffer=>'tw1-'+
        Array.from(new Uint8Array(buffer),v=>v.toString(16).padStart(2,'0')).join(''));hashes.set(signature,pending)
    }
    return pending
  }
  function hide(){hover=undefined;if(grip)grip.hidden=true}
  function rules(entry:Entry,ws:number[],active=-1){
    const selector=pathFor(entry.table,root);if(!selector||ws.length!==entry.cells.length)return ''
    return ws.map((w,i)=>{
      const variable='var(--lmd-drag-column-width)',fixed=w+'px',size=i===active?variable:fixed
      return selector+' > :is(thead,tbody,tfoot) > tr > :nth-child('+(i+1)+')'+
        '{'+(i===active?'--lmd-drag-column-width:'+fixed+';':'')+'--lmd-table-header-white-space:normal;box-sizing:border-box;width:'+size+'!important;min-width:'+size+'!important;max-width:'+size+'!important;overflow-wrap:anywhere}'
    }).join('\n')
  }
  function paint(){
    if(!sheet)return
    const css=Array.from(entries.values(),e=>{
      const ws=widths[e.key]
      return ws&&e.table.isConnected?rules(e,ws):''
    }).join('\n')
    if(sheet.textContent!==css){sheet.textContent=css;invalidateGeometry()}
  }
  function schedule(){generation++;if(!frame)frame=requestAnimationFrame(()=>{frame=0;void collect(generation)})}
  async function collect(version:number){
    const found=new Map<HTMLTableElement,Entry>()
    try{
      for(const pane of root.querySelectorAll(paneSelector)){
        const seen=new Map<string,{table:HTMLTableElement;cells:HTMLTableCellElement[]}[]>()
        for(const t of pane.querySelectorAll<HTMLTableElement>('table')){
          const code=t.closest('pre,code,.vditor-wysiwyg__preview,.vditor-ir__preview')
          // Both rich panes are PRE elements themselves; exclude only an
          // actual nested code/render block rather than the editable pane.
          if(t.closest(paneSelector)!==pane||code&&code!==pane&&pane.contains(code)||t.parentElement?.closest('table'))continue
          const cells=Array.from(t.tHead?.rows[0]?.cells??[])
          if(cells.length<2||cells.length>maxTableColumns||cells.some(c=>c.tagName!=='TH'||c.colSpan!==1||c.rowSpan!==1))continue
          const sig=JSON.stringify(cells.map(label));if(sig.length>8192)continue
          const group=seen.get(sig)??[];group.push({table:t,cells});seen.set(sig,group)
        }
        await Promise.all(Array.from(seen,async ([sig,group])=>{
          if(group.length!==1)return
          const {table,cells}=group[0];found.set(table,{table,cells,signature:sig,key:await digest(sig)})
        }))
      }
    }catch{return}
    if(version!==generation)return
    entries=found;tableAncestors=new WeakSet<Element>()
    // Include ambiguous (unmapped) tables as well via pane observation when
    // their header changes; only mapped table ancestors require path refresh.
    for(const table of entries.keys())for(let el:Element|null=table;el;el=el.parentElement){tableAncestors.add(el);if(el===root)break}
    if(gesture&&!live(gesture.target))end(false)
    if(hover&&!live(hover))hide()
    if(found.size&&load==='new'){load='loading';send({type:'tableWidthsLoad'})}
    paint()
  }
  function live(t:Target){
    const e=entries.get(t.entry.table)
    return !!e&&e.key===t.entry.key&&e.cells[t.index]===t.entry.cells[t.index]&&e.table.isConnected
  }
  function uniquelyCurrent(t:Target){
    const pane=t.entry.table.closest(paneSelector)
    if(!pane||!live(t))return false
    let matches=0
    for(const other of pane.querySelectorAll<HTMLTableElement>('table')){
      const row=other.tHead?.rows[0];if(!row||row.cells.length!==t.entry.cells.length)continue
      if(JSON.stringify(Array.from(row.cells,label))===t.entry.signature){matches++;if(matches>1)return false}
    }
    return matches===1&&JSON.stringify(t.entry.cells.map(label))===t.entry.signature
  }
  function current(t:Target){return !!authority()&&load==='ready'&&!request&&live(t)&&!!t.entry.table.closest(richPane)}
  function position(t:Target){
    if(!grip||!current(t)){hide();return}
    const r=t.entry.cells[t.index].getBoundingClientRect(),table=t.entry.table.getBoundingClientRect()
    const pane=t.entry.table.closest(paneSelector)!.getBoundingClientRect(),right=Math.min(innerWidth,table.right,pane.right)
    const y=Math.max(0,pane.top,table.top,r.top),bottom=Math.min(innerHeight,pane.bottom,table.bottom,r.bottom)
    if(bottom-y<6||r.right<Math.max(0,table.left,pane.left)+3||r.right>right+2){hide();return}
    grip.style.left=Math.min(right-5,r.right-4)+'px';grip.style.top=y+'px';grip.style.height=(bottom-y)+'px'
    grip.hidden=false;hover=t;layoutDirty=false
  }
  function target(e:PointerEvent){
    if(!(e.target instanceof Element))return
    const th=e.target.closest('th');if(!th)return
    const table=th.closest('table'),entry=table&&entries.get(table);if(!entry)return
    let i=entry.cells.indexOf(th);if(i<0)return
    if(geometry?.cell!==th)geometry={cell:th,rect:th.getBoundingClientRect()}
    const rect=geometry.rect
    if(i>0&&e.clientX-rect.left<rect.right-e.clientX)i--
    return {entry,index:i}
  }
  function paintGesture(){
    const g=gesture
    if(!g||!preview)return
    const w=g.next[g.target.index]
    if(g.painted===w)return
    if(!g.rule){
      preview.textContent=rules(g.target.entry,g.next,g.target.index)
      const rule=preview.sheet?.cssRules[g.target.index]
      if(rule instanceof CSSStyleRule)g.rule=rule.style
    }else g.rule.setProperty('--lmd-drag-column-width',w+'px')
    g.painted=w;invalidateGeometry();position(g.target)
  }
  function end(commit:boolean){
    if(!gesture)return
    const g=gesture;gesture=undefined
    if(preview)preview.textContent='';invalidateGeometry()
    if(dragFrame){cancelAnimationFrame(dragFrame);dragFrame=0}
    if(grip?.hasPointerCapture(g.pointer))grip.releasePointerCapture(g.pointer)
    const a=authority()
    if(commit&&g.moved&&a?.domain===g.auth.domain&&a.revision===g.auth.revision&&g.next.some((w,i)=>w!==g.initial[i])&&live(g.target))save(g.target,g.next,a)
    else paint()
    if(hover)position(hover)
  }
  function setWidth(key:string,ws:number[]|null){if(ws)widths[key]=ws;else delete widths[key]}
  function write(step:Step,kind:Request['kind'],a:Witness){
    const ws=kind==='undo'?step.before:step.after
    request={id:++serial,step,kind,branched:false}
    setWidth(step.key,ws);paint();hide()
    send({type:'tableWidthsSave',id:serial,key:step.key,widths:ws,...a})
  }
  function save(t:Target,ws:number[]|null,a:Witness){
    if(request||!current(t)||!uniquelyCurrent(t)||equalWidths(widths[t.entry.key]??null,ws))return
    const anchor=hooks.checkpoint(),liveAuth=authority()
    if(!anchor||!liveAuth||a.domain!==anchor.domain||a.domain!==liveAuth.domain)return
    // The handle is hidden after pointerup. Keep the very next real Ctrl+Z
    // with the editor (not the browser's body, which has no Vditor keymap).
    if(document.activeElement===grip)t.entry.table.closest<HTMLElement>(richPane)?.focus({preventScroll:true})
    write({anchor,key:t.entry.key,before:widths[t.entry.key]??null,after:ws},'record',liveAuth)
  }
  function consume(direction:Direction,anchor:WidthAnchor|undefined){
    const a=authority()
    if(!a||!anchor)return false
    if(request||load==='loading'||load==='new'){
      // Keyboard repeats are ordered after the outstanding SQLite write
      // instead of passing through to an older Markdown step.
      if(deferred.length<50)deferred.push(direction)
      return true
    }
    const step=(direction==='undo'?undo:redo).at(-1)
    if(!step||!at(step.anchor,anchor))return false
    if(load!=='ready')return true
    if(!equalWidths(widths[step.key]??null,direction==='undo'?step.after:step.before)){
      undo=[];redo=[];hooks.changed(false);return true
    }
    write(step,direction,a);return true
  }
  function ack(ok:boolean){
    if(!request)return
    const {step,kind,branched,invalidated}=request
    request=undefined
    if(invalidated){reload();return}
    if(!ok){
      setWidth(step.key,kind==='undo'?step.after:step.before)
      deferred=[];paint();hooks.changed(false);reload();return
    }
    if(kind==='record'){
      undo.push(step);redo=[];if(undo.length>50)undo.shift()
    }else if(kind==='undo'){
      undo.pop();if(!branched)redo.push(step)
    }else{redo.pop();undo.push(step)}
    paint();hooks.changed(kind==='record');drain()
  }
  function reload(){
    // A transport error may have lost a successful response. Consult SQLite
    // before permitting another metadata edit; never guess from Markdown.
    load='loading';send({type:'tableWidthsLoad'})
  }
  function drain(){
    while(!request&&deferred.length&&authority())hooks.dispatch(deferred.shift()!)
    if(!authority())deferred=[]
  }
  function start(){
    if(supported||!globalThis.crypto?.subtle)return
    supported=true
    sheet=document.createElement('style');preview=document.createElement('style');document.head.append(sheet,preview)
    grip=document.createElement('button');grip.type='button';grip.className='lmd-table-width-grip';grip.hidden=true
    grip.setAttribute('aria-label','调整列宽');grip.title='拖动调整列宽；双击恢复此表自动列宽'
    document.body.append(grip)
    const observer=new MutationObserver(records=>{
      invalidateGeometry()
      for(const r of records){
        const el=r.target instanceof Element?r.target:r.target.parentElement
        if(el?.closest('thead')||r.type==='childList'&&(
          Array.from([...r.addedNodes,...r.removedNodes]).some(n=>n instanceof Element&&(n.matches('table,thead')||!!n.querySelector('table')))||
          !!el&&tableAncestors.has(el)&&Array.from([...r.addedNodes,...r.removedNodes]).some(n=>n.nodeType===1)
        )){if(gesture)end(false);schedule();return}
      }
    })
    observer.observe(root,{subtree:true,childList:true,characterData:true});schedule()
    root.addEventListener('pointerover',e=>{
      if(load==='failed'&&e.target instanceof Element&&e.target.closest('th')){load='new';schedule()}
    })
    document.addEventListener('pointermove',e=>{
      if(gesture){
        if(e.pointerId!==gesture.pointer)return
        const g=gesture,delta=e.clientX-g.startX
        if(Math.abs(delta)>1)g.moved=true
        g.next[g.target.index]=bounded(g.initial[g.target.index]+delta)
        if(!dragFrame&&g.painted!==g.next[g.target.index])dragFrame=requestAnimationFrame(()=>{dragFrame=0;paintGesture()})
        return
      }
      if(e.target===grip)return
      const t=target(e);if(t){if(layoutDirty||t.entry!==hover?.entry||t.index!==hover?.index||grip?.hidden)position(t)}else if(hover)hide()
    },{passive:true})
    const begin=(e:PointerEvent,t:Target)=>{
      invalidateGeometry()
      if(e.button!==0||!grip||!current(t))return
      e.preventDefault();e.stopPropagation();position(t)
      // Focus the resize control even when the editor has not yet been
      // clicked after a reopen. Escape must reach the sandbox, not the host.
      // Pending typing can advance sourceRevision here. Capture authority
      // *after* settlement, not before that final accepted text batch.
      if(!hooks.checkpoint())return
      const a=authority();if(!a||!current(t))return
      grip.focus({preventScroll:true})
      const initial=t.entry.cells.map(c=>bounded(c.getBoundingClientRect().width))
      gesture={target:t,startX:e.clientX,initial,next:[...initial],auth:a,pointer:e.pointerId,moved:false}
      grip.setPointerCapture(e.pointerId)
    }
    grip.addEventListener('pointerdown',e=>{if(hover)begin(e,hover)})
    root.addEventListener('pointerdown',e=>{
      invalidateGeometry();const t=target(e);if(t&&Math.abs(t.entry.cells[t.index].getBoundingClientRect().right-e.clientX)<=4)begin(e,t)
    },true)
    grip.addEventListener('pointerup',e=>{if(gesture?.pointer===e.pointerId)end(true)})
    grip.addEventListener('lostpointercapture',()=>end(false))
    grip.addEventListener('pointercancel',()=>end(false));window.addEventListener('blur',()=>end(false))
    grip.addEventListener('dblclick',e=>{e.preventDefault();const a=authority();if(a&&hover&&widths[hover.entry.key])save(hover,null,a)})
    grip.addEventListener('keydown',e=>{
      const a=authority(),t=hover;if(!a||!t||!current(t))return
      if(e.key==='Home'){e.preventDefault();save(t,null,a)}
      else if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault()
        const ws=t.entry.cells.map(c=>bounded(c.getBoundingClientRect().width))
        ws[t.index]=bounded(ws[t.index]+(e.key==='ArrowLeft'?-8:8));save(t,ws,a)
      }
    })
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&gesture){e.preventDefault();e.stopPropagation();end(false)}},true)
    document.addEventListener('scroll',()=>{invalidateGeometry();if(hover)position(hover)},true)
    window.addEventListener('resize',()=>{invalidateGeometry();if(hover)position(hover)})
    window.addEventListener('localmd:document-layout',()=>{invalidateGeometry();if(hover)position(hover)})
  }
  return {
    consume,
    hasHistory(){return !!(request||undo.length||redo.length)},
    availability(a:WidthAnchor){
      return {undo:!!undo.length&&at(undo.at(-1)!.anchor,a),redo:!!redo.length&&at(redo.at(-1)!.anchor,a)}
    },
    newText(){if(redo.length)redo=[];if(deferred.length)deferred=[];if(request)request.branched=true},
    clearHistory(){undo=[];redo=[];deferred=[];if(request)request.invalidated=true},
    sync(){if(gesture&&!authority())end(false);if(hover&&!current(hover))hide()},
    message(data:{type:string;widths?:TableWidthMap;id?:number;ok?:boolean}){
      if(data.type==='tableWidthSupport'){start();return true}
      if(!supported)return false
      if(data.type==='tableWidthsLoaded'){
        widths=Object.fromEntries(Object.entries(data.widths??{}).filter(([k,v])=>tableWidthKey.test(k)&&validWidths(v)))
        load='ready';paint();drain();return true
      }
      if(data.type==='tableWidthsLoadFailed'){load='failed';return true}
      if(data.type==='tableWidthsSaved'){
        if(request&&data.id===request.id)ack(data.ok===true)
        return true
      }
      return false
    }
  }
}
