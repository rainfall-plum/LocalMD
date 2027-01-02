// UI lives outside the editable pane. A row number is scoped to one exact
// source/permission snapshot, never a permanent document or DOM node ID.
import type {BlockFailure,BlockModel} from './block-model'
import {captureSelectionWitness,verifyPlainParagraphSelection,type SelectionWitness} from './history-selection'
import {plainWholeGroup,wholeGroupMoveProof,type WholeGroup} from './block-group-selection'
import {createBlockDragGhost} from './block-drag-ghost'
import {canPreviewListItemTransfer,planListItemMove,planListItemTransfer} from './list-item-move'
import {planBlockTransaction} from './block-transaction'
import {exportPortableMarkdown,portableWarningText} from '../shared/portableMarkdown'
type Command=Parameters<typeof planBlockTransaction>[2]
type Plan=Extract<ReturnType<typeof planBlockTransaction>,{kind:'edit'}>
type OwnerIdentity={source:string;revision:number;epoch:number;domain:string;authoritySeq:number;mode:'wysiwyg'|'ir'|'sv';pane:HTMLElement}
type Owner=OwnerIdentity&{render:(md:string)=>string}
// A segmented edit restores its directional selection before the native
// history snapshot, including when the selection palette is not enabled.
type SelectionVerifier={verify:(pane:HTMLElement,next:boolean,apply:boolean)=>boolean}
export type InlineSelectionProof=SelectionVerifier&({kind:'inline-marks';requireExact?:true}|{kind:'whole-blocks';
 before:SelectionWitness;after:SelectionWitness})
export type BlockControlsOwner={
  current:()=>boolean; visible:()=>boolean; sample:()=>Owner|undefined
  pane:()=>HTMLElement|undefined
  identity:()=>OwnerIdentity|undefined
  model:(owner:Owner,exactParagraphs:boolean)=>{ok:true;model:BlockModel}|BlockFailure
  index:(node:Element,model:BlockModel)=>number|undefined
  apply:(owner:Owner,plan:Plan,scope?:'selected-content'|'selected-fold'|InlineSelectionProof)=>boolean
  notice:(text:string)=>void
}
function button(label:string,caption=label){
  const b=document.createElement('button');b.type='button';b.textContent=caption;b.setAttribute('aria-label',label);return b
}
const names:Record<string,string>={NodeHeading:'标题',NodeParagraph:'段落',NodeList:'列表',NodeBlockquote:'引用',NodeCodeBlock:'代码',NodeTable:'表格',NodeThematicBreak:'分隔线'}
export function installBlockControls(root:HTMLElement,host:BlockControlsOwner){
  const launch=button('块操作','块操作'),grip=button('选择或拖动此块','⠿'),panel=document.createElement('section')
  launch.className='lmd-block-launch';launch.title='块操作（Alt+Shift+B）';launch.setAttribute('aria-expanded','false')
  grip.className='lmd-block-grip';grip.draggable=true;grip.title='选择或拖动此块';grip.hidden=true
  panel.className='lmd-block-panel';panel.hidden=true;panel.setAttribute('role','dialog');panel.setAttribute('aria-label','块操作')
  const head=document.createElement('header'),title=document.createElement('strong'),dismiss=button('关闭块操作','×')
  title.textContent='块操作';head.append(title,dismiss)
  const help=document.createElement('small');help.textContent='Shift 可连续选择；拖动可调整顺序。'
  const rows=document.createElement('div');rows.className='lmd-block-rows';rows.setAttribute('role','listbox');rows.setAttribute('aria-label','文档块');rows.setAttribute('aria-multiselectable','true')
  const ops=document.createElement('div');ops.className='lmd-block-actions'
  const marker=document.createElement('div');marker.className='lmd-block-drop';marker.hidden=true
  panel.append(head,help,rows,ops);document.body.append(panel,grip,marker)
  const ghost=createBlockDragGhost(),markerMeasure=document.createElement('canvas').getContext('2d')
  let enabled=false,listeners:AbortController|undefined,owner:Owner|undefined,model:BlockModel|undefined
  let anchor=0,focus=0,hover:Element|undefined,drag=false,before:number|undefined
  type ItemHit={root:Element;list:Element;item:Element;path:number[];index:number}
  let hoverItem:ItemHit|undefined,dragItem:ItemHit|undefined,dropList:Element|undefined
  let dragSourceIndex=-1,previewRoot:Element|undefined,previewAllowed=false
  // DOM identities only decorate the current gesture. They never authorize a
  // move: the actual drop still resolves its exact revision-local index.
  let dragRoots:Set<Element>|undefined,dragFirst:Element|undefined,dragLast:Element|undefined
  let dropPoint:{x:number;y:number}|undefined,dropFrame=0
  let opener:HTMLElement|undefined,rangePress:Element|undefined
  type GroupPress={kind:'blocked'}|{kind:'exact';owner:OwnerIdentity;selection:SelectionWitness;hit:Element}
  let groupPress:GroupPress|undefined,dragGroup:WholeGroup|undefined,dragGroupOwner:OwnerIdentity|undefined
  let resumeHover=false
  const same=(a:OwnerIdentity,b:OwnerIdentity)=>a.epoch===b.epoch&&a.domain===b.domain&&a.mode===b.mode&&a.pane===b.pane&&a.revision===b.revision&&a.source===b.source
  const bounds=()=>({first:Math.min(anchor,focus),last:Math.max(anchor,focus)})
  const active=()=>enabled&&host.current()
  const visible=()=>enabled&&host.visible()
  function stopDrag(){groupPress=undefined;dragGroup=dragGroupOwner=undefined;cancelAnimationFrame(dropFrame);dropFrame=0;dropPoint=undefined;drag=false;dragItem=dropList=previewRoot=undefined;dragSourceIndex=-1;previewAllowed=false;dragRoots=undefined;dragFirst=dragLast=undefined;before=undefined;marker.hidden=true;ghost.clear();rows.querySelector('[data-drop]')?.removeAttribute('data-drop')}
  function reset(restore=false){
    groupPress=undefined;resumeHover=false
    if(!owner&&!model&&!hover&&!drag&&panel.hidden&&grip.hidden)return
    const back=opener;opener=undefined;rangePress=undefined;owner=undefined;model=undefined;hover=undefined;hoverItem=undefined
    if(typeof Highlight!=='undefined'&&CSS.highlights)CSS.highlights.delete('lmd-selected-blocks')
    stopDrag();panel.hidden=true;rows.replaceChildren();grip.hidden=true;launch.setAttribute('aria-expanded','false')
    launch.disabled=!active()
    if(restore&&visible())(back?.isConnected&&!back.hidden&&!launch.disabled?back:host.pane())?.focus({preventScroll:true})
  }
  function sample(){
    const next=active()?host.sample():undefined
    if(!next){reset();return}
    if(owner&&model&&same(owner,next))return true
    const parsed=host.model(next,false)
    if(!parsed.ok){host.notice(parsed.reason.toLowerCase().includes('budget')?'文档超出块操作处理范围，仍可正常编辑。':'当前文档无法安全分块，原文未修改。');reset();return}
    owner=next;model=parsed.model;return true
  }
  function fresh(){
    if(!owner||!model||!active())return false
    // Settling native input can synchronously invalidate and reset this panel.
    const previous=owner,live=host.sample()
    if(!live||owner!==previous||!same(previous,live)){reset();host.notice('文档已变化，请重新选择内容块。');return false}
    return true
  }
  function select(index:number,extend=false,moveFocus=true){
    if(!model||index<0||index>=model.blocks.length)return
    if(!extend)anchor=index
    focus=index
    const {first,last}=bounds()
    if(!panel.hidden&&owner?.mode!=='sv'&&typeof Highlight!=='undefined'&&CSS.highlights){
      CSS.highlights.delete('lmd-selected-blocks')
      const a=owner?.pane.children[first],b=owner?.pane.children[last]
      if(a&&b&&host.index(a,model)===first&&(a===b||host.index(b,model)===last)){
        const range=document.createRange();range.setStartBefore(a);range.setEndAfter(b)
        CSS.highlights.set('lmd-selected-blocks',new Highlight(range))
      }
    }
    for(const item of Array.from(rows.children)){
      const b=item as HTMLButtonElement, i=Number(b.dataset.index)
      b.setAttribute('aria-selected',String(i>=first&&i<=last));b.tabIndex=i===focus?0:-1
      if(i===focus&&moveFocus)b.focus({preventScroll:true})
    }
    if(moveFocus)(rows.children[focus] as HTMLElement)?.scrollIntoView({block:'nearest'})
    syncActions()
  }
  function syncActions(){
    const {first,last}=bounds()
    const paused=!active()
    panel.setAttribute('aria-busy',String(paused))
    help.textContent=paused?'正在确认文档状态，暂不能执行块操作。':'Shift 可连续选择；拖动可调整顺序。'
    copy.disabled=copyRaw.disabled=paused||!model
    const selected=model?.blocks.slice(first,last+1)??[]
    const guarded=paused||!selected.length||selected.some(b=>b.protected)
    del.disabled=dup.disabled=guarded
    const moveGuarded=paused||!selected.length||selected.some(b=>!b.movable)
    up.disabled=moveGuarded||first===0
    down.disabled=moveGuarded||last===(model?.blocks.length??0)-1
    convert.disabled=guarded||!selected.every(b=>['NodeHeading','NodeParagraph','NodeList','NodeBlockquote'].includes(b.type))
    for(const row of Array.from(rows.children) as HTMLElement[]){
      row.draggable=!paused&&model?.blocks[Number(row.dataset.index)]?.movable===true
    }
  }
  function show(index=0,from:HTMLElement=launch){
    if(!sample()||!model?.blocks.length){reset();return}
    opener=from;panel.hidden=false;launch.setAttribute('aria-expanded','true');grip.hidden=true
    const frag=document.createDocumentFragment()
    model.blocks.forEach((b,i)=>{
      const r=button('第 '+(i+1)+' 块','');r.className='lmd-block-option';r.dataset.index=String(i);r.draggable=b.movable;r.setAttribute('role','option')
      const label=document.createElement('small');label.textContent=names[b.type]??'块'
      const summary=document.createElement('span');summary.textContent=model!.source.slice(b.start,Math.min(b.end,b.start+80)).replace(/\s+/g,' ').trim()||'空块'
      r.removeAttribute('aria-label');r.append(label,summary);r.onclick=e=>select(i,e.shiftKey);frag.append(r)
    })
    rows.replaceChildren(frag);select(Math.max(0,Math.min(index,model.blocks.length-1)))
    positionPanel()
  }
  function positionPanel(){
    if(panel.hidden)return
    const r=launch.isConnected&&launch.getClientRects().length?launch.getBoundingClientRect():{left:12,bottom:39}
    // Keep the text's left edge available for Shift-click range extension.
    // In a narrow editor use the lower edge instead of covering the first line.
    panel.style.left=Math.max(8,innerWidth-panel.offsetWidth-8)+'px'
    panel.style.top=Math.max(8,innerWidth<560?innerHeight-panel.offsetHeight-8:Math.min(innerHeight-panel.offsetHeight-8,r.bottom+4))+'px'
  }
  function runItem(item:ItemHit,dest:number,target?:Element){
    if(!model||!owner||!fresh())return
    // Settling input in fresh() may rebuild the rich DOM. Never treat old
    // detached rows or indexes as permission to operate on new siblings.
    if(item.list.children[item.index]!==item.item||!item.root.contains(item.list))return
    const index=nodeIndex(item.root),to=target?nodeIndex(target):undefined
    const plan=index===undefined?undefined:target
      ?to===undefined?undefined:planListItemTransfer(model,index,item.index,to,dest,owner.render)
      :planListItemMove(model,index,item.path,item.index,dest,owner.render)
    if(!plan){host.notice('此列表项的原文边界不能安全调整，未修改内容。');return}
    let ok=false
    try{ok=host.apply(owner,plan)}catch{}
    reset()
    if(!ok)host.notice('当前视图不能保存此列表调整，原文未修改。')
  }
  function runGroup(dest:number){
    const group=dragGroup
    if(!group||!model||!owner||!dragGroupOwner||!fresh())return
    const live=host.identity()
    if(!live||!same(live,dragGroupOwner)||live.authoritySeq!==dragGroupOwner.authoritySeq||!groupSurface(live.pane))return
    // Native HTML5 drag keeps the original selection in supported browsers.
    // If it changed (another selection, lost owner, or unsupported browser),
    // cancel instead of restoring stale text over a new user selection.
    const selected=captureSelectionWitness(live.mode,live.pane,live.source,false,false)
    if(selected.kind!=='source'||selected.anchor!==group.selection.anchor||selected.focus!==group.selection.focus)return
    const plan=planBlockTransaction(model,{first:group.first,last:group.last},{type:'move',before:dest},owner.render)
    if(!plan.ok||plan.kind!=='edit'){
      if(!plan.ok&&plan.reason!=='noChange')host.notice('无法安全移动所选块。')
      return
    }
    const witness=wholeGroupMoveProof(model,group,plan)
    if(!witness||!witness.verify(owner.pane,false,false)){host.notice('无法确认当前所选块。');return}
    let ok=false
    try{ok=host.apply(owner,plan,witness)}catch{}
    if(ok)reset()
    else host.notice('无法安全移动所选块。')
  }
  function run(cmd:Command){
    if(!model||!owner||!fresh())return
    const plan=planBlockTransaction(model,bounds(),cmd,owner.render)
    if(!plan.ok){if(plan.reason!=='noChange')host.notice(plan.reason==='wouldRetargetHeading'?'此操作会改变现有标题链接的目标，原文未修改。':'此操作不能无损保留 Markdown，原文未修改。');return}
    if(plan.kind!=='edit')return
    let ok=false
    try{ok=host.apply(owner,plan)}catch{/* Never dispatch a fallback edit on an unverified projection. */}
    if(ok)reset()
    else {reset();host.notice('当前视图不能无损执行此操作。请切换分屏预览后重试。')}
  }
  const copy=button('复制选中的块','复制'),copyRaw=button('复制所选块原文','原文'),dup=button('创建副本','创建副本'),del=button('删除选中的块','删除'),up=button('上移选中的块','上移'),down=button('下移选中的块','下移')
  const convert=document.createElement('select');convert.setAttribute('aria-label','转换块类型')
  const target=['paragraph','h1','h2','h3','h4','h5','h6','bullet','ordered','quote'] as const
  ;['转换为…','正文','一级标题','二级标题','三级标题','四级标题','五级标题','六级标题','无序列表','有序列表','引用'].forEach((label,i)=>{const o=document.createElement('option');o.textContent=label;o.value=String(i);convert.append(o)})
  convert.onchange=()=>{const i=Number(convert.value);convert.selectedIndex=0;if(i)run({type:'convert',to:target[i-1]})}
  copy.title='复制便携 Markdown 内容（Ctrl+C 保留原文）';copyRaw.title='复制所选块原文'
  ops.append(copy,copyRaw,dup,up,down,del,convert)
  let portableCopy=false
  function copyTo(e:ClipboardEvent){
    if(panel.hidden||!panel.contains(document.activeElement)||!e.clipboardData)return
    e.preventDefault();e.stopImmediatePropagation()
    if(!model||!owner||!fresh())return
    const plan=planBlockTransaction(model,bounds(),{type:'copy'},owner.render)
    if(!plan.ok||plan.kind!=='copy')return
    const selected=bounds()
    const result=!portableCopy?{text:plan.text,warnings:[]}:exportPortableMarkdown(plan.text,{
      render:owner.render,fragment:selected.first!==0||selected.last!==model.blocks.length-1
    })
    e.clipboardData.setData('text/plain',result.text);e.clipboardData.setData('text/markdown',result.text)
    if(result.warnings.length)host.notice(portableWarningText(result.warnings))
  }
  copy.onclick=()=>{portableCopy=true
    try{if(!document.execCommand('copy'))host.notice('未取得剪贴板权限。请重试复制。')}
    finally{portableCopy=false}
  }
  copyRaw.onclick=()=>{if(!document.execCommand('copy'))host.notice('未取得剪贴板权限。请在块列表中按 Ctrl+C。')}
  dup.onclick=()=>run({type:'duplicate'});up.onclick=()=>run({type:'move',before:bounds().first-1})
  down.onclick=()=>run({type:'move',before:bounds().last+2});del.onclick=()=>run({type:'delete'});dismiss.onclick=()=>reset(true)
  launch.onclick=()=>{if(!panel.hidden){reset(true);return}show()}
  function direct(target:EventTarget|null){
    const pane=host.pane()
    if(!pane||pane instanceof HTMLTextAreaElement||!(target instanceof Element)||!pane.contains(target))return
    let el=target
    while(el.parentElement&&el.parentElement!==pane)el=el.parentElement
    if(el.parentElement===pane)return el
  }
  // Find the deepest visible row at Y, independently of which ancestor's
  // indentation/padding was hit. The same item owns the whole approach
  // corridor from its body to the common outer gutter.
  function itemAtY(list:Element,y:number,depth=0):{item:Element;index:number;rect:DOMRect}|undefined{
    if(depth>=10||!list.children.length)return
    let low=0,high=list.children.length
    while(low<high){const mid=(low+high)>>>1;if(list.children[mid].getBoundingClientRect().bottom<y)low=mid+1;else high=mid}
    const item=list.children[low],r=item?.getBoundingClientRect()
    if(!item?.matches('li')||!r?.height||y<r.top-5||y>r.bottom+1)return
    for(const child of item.children){
      if(!child.matches('ul,ol'))continue
      const box=child.getBoundingClientRect()
      if(box.height>0&&y>=box.top&&y<=box.bottom)return itemAtY(child,y,depth+1)??{item,index:low,rect:r}
    }
    return {item,index:low,rect:r}
  }
  function hitItem(block:Element,y:number):(ItemHit&{rect:DOMRect})|undefined{
    if(!block.matches('ul,ol'))return
    const hit=itemAtY(block,y),item=hit?.item,list=item?.parentElement
    if(!hit||!item||!list?.matches('ul,ol')||!block.contains(item))return
    // The same synchronous geometry search already identified the sibling.
    // No persisted DOM cache, no delayed hit target, no change to source proof.
    const {index,rect}=hit
    const path:number[]=[];let cursor:Element=list
    while(cursor!==block){
      const parentItem=cursor.parentElement,parent=parentItem?.parentElement
      if(!parentItem?.matches('li')||!parent?.matches('ul,ol')||!block.contains(parent))return
      path.unshift(Array.from(parent.children).indexOf(parentItem),Array.from(parentItem.children).filter(c=>c.matches('ul,ol')).indexOf(cursor))
      if(path.length>20||path.some(i=>i<0))return
      cursor=parent
    }
    return {root:block,item,list,path,index,rect}
  }
  function nodeIndex(el:Element|undefined){return el&&model?host.index(el,model):undefined}
  grip.onclick=()=>{
    if(!hover||!sample())return
    const i=nodeIndex(hover)
    if(i===undefined){host.notice('无法确认此块的原文位置，请从工具栏的块操作中选择。');reset();return}
    show(i)
  }
  // Only resolve empty space inside the actual editing surface. Never let a
  // toolbar, dialog, nested control or unrelated document claim a drop.
  // Direct blocks are in normal vertical flow. Their horizontal hit area
  // includes a *virtual* grip gutter (no overlay covering editable text).
  function fromSurface(target:EventTarget|null,x:number,y:number,drop=false){
    const block=direct(target)
    if(block)return block
    const pane=host.pane()
    if(!pane||pane instanceof HTMLTextAreaElement||target!==pane||!pane.children.length)return
    // Over bare editable space, a short table is still a top-level block.
    // The painted accepting lane and the real drop must agree even past
    // its last cell. Hover targeting and other UI surfaces stay unchanged.
    const lane=drop?contentLane(pane,pane.getBoundingClientRect()):undefined
    const hit=(el:Element,r:DOMRect)=>x>=Math.max(0,Math.min((lane?.left??r.left)-36,!grip.hidden&&el===hover?grip.getBoundingClientRect().left:r.left))&&x<=(lane?.right??r.right)+12&&y>=r.top&&y<=r.bottom?el:undefined
    if(hover&&hover.parentElement===pane&&hit(hover,hover.getBoundingClientRect()))return hover
    // Entering through the gutter, or crossing paragraph margins. Do not
    // build an AST or scan all rows on every pointermove.
    const children=pane.children
    let low=0,high=children.length
    while(low<high){
      const mid=(low+high)>>>1
      if(children[mid]!.getBoundingClientRect().bottom<y)low=mid+1
      else high=mid
    }
    const next=children[low],prev=low>0?children[low-1]:undefined
    let candidate:Element|undefined,best=Infinity
    for(const el of [prev,next]){
      if(!el)continue
      const r=el.getBoundingClientRect()
      if(!r.height||x<Math.max(0,(lane?.left??r.left)-36)||x>(lane?.right??r.right)+12)continue
      const distance=Math.max(r.top-y,y-r.bottom,0)
      // Adjacent blocks can have generous Markdown margins. A drag into
      // those internal gaps means insert between them. At document ends
      // deliberately do not catch drops far out in the empty workspace.
      if(distance<best&&distance<=(drop&&prev&&next?Infinity:drop?56:10)){best=distance;candidate=el}
    }
    return candidate
  }
  function contentLane(surface:HTMLElement,box:DOMRect){
    const style=getComputedStyle(surface),origin=box.left+surface.clientLeft-surface.scrollLeft
    return {left:origin+(parseFloat(style.paddingLeft)||0),right:origin+surface.clientWidth-(parseFloat(style.paddingRight)||0)}
  }
  function verticalWindow(surface:Element){
    const rect=surface.getBoundingClientRect()
    return {top:Math.max(0,rect.top),bottom:Math.min(innerHeight,rect.bottom)}
  }
  function unhover(){resumeHover=false;if(!grip.hidden)grip.hidden=true;hover=undefined;hoverItem=undefined}
  let pointerX=0,pointerY=0,hoverFrame=0
  function placeGrip(target:EventTarget|null){
    const el=fromSurface(target,pointerX,pointerY)
    if(!el){unhover();return}
    const pane=host.pane()
    if(!pane){unhover();return}
    const actualItem=hitItem(el,pointerY)
    let item=actualItem
    if(item&&item.list.children.length<2){
      // A singleton nested list has no same-parent reorder destination. Do
      // not misleadingly advertise its ancestor list as the hovered item.
      if(item.path.length){unhover();return}
      item=undefined
    }
    const outer=el.getBoundingClientRect(),r=item&&actualItem?actualItem.rect:outer,view=verticalWindow(pane)
    // Every level shares the left edge of the outer Markdown column. Native
    // LI rects start at *text*, so positioning at li.left covers its bullet,
    // number, fold disclosure or checkbox (and nested ancestors' gutters).
    let limit=outer.left
    if(actualItem){
      const hit=actualItem,style=getComputedStyle(hit.item),font=parseFloat(style.fontSize)||16,markerRect=hit.rect
      if(hit.list.matches('ol')&&style.listStyleType!=='none'){
        const list=hit.list as HTMLOListElement,li=hit.item as HTMLLIElement
        let number=li.hasAttribute('value')?li.value:list.start+hit.index*(list.reversed?-1:1),label=String(number)
        if(style.listStyleType.includes('alpha')&&number>0){
          label=''
          while(number>0){number--;label=String.fromCharCode(97+number%26)+label;number=Math.floor(number/26)}
        }else if(style.listStyleType.includes('roman')&&number>0&&number<=3999){
          label=''
          for(const [value,letters] of [[1000,'m'],[900,'cm'],[500,'d'],[400,'cd'],[100,'c'],[90,'xc'],[50,'l'],[40,'xl'],[10,'x'],[9,'ix'],[5,'v'],[4,'iv'],[1,'i']] as const)
            while(number>=value){label+=letters;number-=value}
        }
        if(style.listStyleType.startsWith('upper'))label=label.toUpperCase()
        const text=label+'. '
        // Reserve the rendered counter's glyph width plus native separation.
        if(markerMeasure)markerMeasure.font=style.font||font+'px sans-serif'
        const markerWidth=Math.max(font*.9,(markerMeasure?.measureText(text).width??text.length*font*.85)+font*.25)
        limit=Math.min(limit,markerRect.left-markerWidth)
      }
      if(hit.item.hasAttribute('data-lmd-fold'))limit=Math.min(limit,markerRect.left-30)
      // The actual checkbox hit box is authoritative, even if Vditor changes
      // indentation or if the item uses a paragraph-wrapped task marker.
      const check=hit.item.querySelector(':scope > input[type=checkbox],:scope > p:first-child > input[type=checkbox]')
      const checkRect=check?.getBoundingClientRect()
      if(checkRect?.width)limit=Math.min(limit,checkRect.left)
    }
    const width=Math.min(22,Math.floor(limit)-2),height=23
    // The editor surface begins below the actual, possibly wrapped toolbar.
    if(width<8||view.bottom-view.top<height||r.bottom<=view.top||r.top>=view.bottom){unhover();return}
    hover=el;hoverItem=item;if(grip.hidden)grip.hidden=false
    const left=Math.max(0,Math.floor(limit)-width-2),top=Math.max(view.top,Math.min(r.top+1,view.bottom-height))
    // When optional native property chrome occupies this exact lane, give
    // it precedence. Never obscure its actual interactive hit targets.
    const property=root.querySelector<HTMLElement>('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]')
    const box=property?.getBoundingClientRect()
    if(box?.height&&property?.getClientRects().length&&getComputedStyle(property).visibility!=='hidden'&&box.left<left+width&&box.right>left&&box.top<top+height&&box.bottom>top){unhover();return}
    if(grip.style.width!==width+'px')grip.style.width=width+'px'
    if(grip.style.left!==left+'px')grip.style.left=left+'px'
    if(grip.style.top!==top+'px')grip.style.top=top+'px'
  }
  function pointer(e:PointerEvent){
    if(drag&&e.isTrusted&&e.pointerType==='mouse'&&e.buttons===0)stopDrag()
    if(e.pointerType!=='mouse'||e.buttons){if(!active())unhover();return}
    if(!panel.hidden||drag)return
    pointerX=e.clientX;pointerY=e.clientY
    if(!active()){
      const next=visible()&&fromSurface(e.target,pointerX,pointerY)
      unhover();resumeHover=!!next;return
    }
    if(e.target!==grip)placeGrip(e.target)
  }
  function refreshHover(){
    if(!hover||drag||hoverFrame)return
    hoverFrame=requestAnimationFrame(()=>{
      hoverFrame=0
      if(!hover||drag||!active()||!panel.hidden)return
      // The previous fixed handle can now overlap a different block. Hit-test
      // the real scrolled surface, not that stale floating button.
      grip.hidden=true;placeGrip(document.elementFromPoint(pointerX,pointerY))
    })
  }
  function key(e:KeyboardEvent){
    if(!visible()||e.isComposing||e.keyCode===229)return
    if(e.altKey&&e.shiftKey&&!e.ctrlKey&&!e.metaKey&&e.code==='KeyB'&&(host.pane()?.contains(e.target as Node)||panel.contains(e.target as Node))){
      e.preventDefault();e.stopPropagation();if(panel.hidden){if(active())show()}else reset(true);return
    }
    if(panel.hidden||!panel.contains(e.target as Node))return
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();reset(true);return}
    if(!active()&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='c'){e.preventDefault();return}
    if(!rows.contains(e.target as Node)||!model)return
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='a'){e.preventDefault();anchor=0;select(model.blocks.length-1,true);return}
    if(e.key==='Delete'){e.preventDefault();if(!del.disabled)del.click();return}
    if(e.key!=='ArrowDown'&&e.key!=='ArrowUp'&&e.key!=='Home'&&e.key!=='End')return
    e.preventDefault()
    if(e.altKey){if(e.key==='ArrowDown')down.click();else if(e.key==='ArrowUp')up.click();return}
    select(e.key==='Home'?0:e.key==='End'?model.blocks.length-1:Math.max(0,Math.min(model.blocks.length-1,focus+(e.key==='ArrowDown'?1:-1))),e.shiftKey)
  }
  function rowOf(target:EventTarget|null){return target instanceof Element?target.closest<HTMLElement>('.lmd-block-option'):null}
  // Capture the native selection before the button focuses/collapses it.
  // No parsing on pointer moves, or on ordinary single-root drag presses.
  // An ambiguous cross-root selection must never degrade into a single drag.
  function groupSurface(pane:HTMLElement){
    const doc=pane.ownerDocument,active=doc.activeElement
    // Neutral BODY focus is the real Chromium end-of-drag state; a focused
    // unrelated toolbar/dialog is not an active selection owner. A fresh
    // trusted grip still has to prove the exact visible pane's raw range.
    return pane.isConnected&&doc.hasFocus()&&(active===pane||active===grip||active===doc.body)&&
      pane.getClientRects().length>0&&getComputedStyle(pane).visibility==='visible'
  }
  function captureGroupPress(e:PointerEvent):GroupPress|undefined{
    if(e.target!==grip||!panel.hidden||!e.isTrusted||!e.isPrimary||e.button!==0||e.pointerType!=='mouse')return
    const pane=host.pane(),selection=pane?.ownerDocument.getSelection()
    if(!pane||pane instanceof HTMLTextAreaElement||!selection||selection.isCollapsed||!selection.anchorNode||!selection.focusNode)return
    const a=selection.anchorNode,f=selection.focusNode
    const top=(n:Node)=>direct(n instanceof Element?n:n.parentElement)
    const x=top(a),y=top(f)
    if(selection.rangeCount!==1)return {kind:'blocked'}
    const hit=hover
    if(x&&x===y){
      if(!hoverItem||hoverItem.root!==x)return // existing non-list single-root behavior
      const li=(n:Node)=>(n instanceof Element?n:n.parentElement)?.closest('li')
      const aItem=li(a),fItem=li(f),item=hoverItem.item
      if(aItem&&aItem===fItem)return // native range wholly within one list item
      if(item.isConnected&&x.contains(item)){
        try{if(!selection.getRangeAt(0).intersectsNode(item))return}
        catch{return {kind:'blocked'}}
      }
      // Cross-item list selections are not supported groups yet; never
      // silently move just one selected item.
      return {kind:'blocked'}
    }
    // A grip with a proven disjoint root still owns the old single-block
    // gesture. Do not guess at ambiguous boundaries or a stale hover.
    if(hit?.parentElement===pane&&hit.isConnected){
      try{if(!selection.getRangeAt(0).intersectsNode(hit))return}
      catch{return {kind:'blocked'}}
    }
    const stamp=host.identity()
    if(!stamp||stamp.pane!==pane||!hit||selection.rangeCount!==1||!x||!y||
       pane.children.length>512||Array.from(pane.children).some(n=>!(n instanceof HTMLParagraphElement)))return {kind:'blocked'}
    // A cancelled native drag can leave focus on its grip while retaining
    // the actual selected text. This fresh trusted grip press is sufficient
    // to re-prove that range; never infer source positions from focus.
    if(!groupSurface(pane))return {kind:'blocked'}
    const mapped=captureSelectionWitness(stamp.mode,pane,stamp.source,false,false)
    if(mapped.kind!=='source'||mapped.anchor===mapped.focus)return {kind:'blocked'}
    return {kind:'exact',owner:stamp,selection:mapped,hit}
  }
  function dragStart(e:DragEvent){
    const row=rowOf(e.target)
    if(!row&&e.target!==grip)return
    const press=groupPress
    stopDrag()
    if(!active()||!e.dataTransfer){e.preventDefault();return}
    if(!row&&press?.kind==='blocked'){host.notice('请完整选中连续普通段落后拖拽多块。');e.preventDefault();return}
    // Sampling may synchronously settle pending input and clear hover; the
    // original DOM element remains only a candidate for fresh source proof.
    const hit=hover,item=hoverItem
    if(!(row?!panel.hidden&&rows.contains(row)&&fresh():sample())||!model){e.preventDefault();return}
    const i=row?Number(row.dataset.index):nodeIndex(hit)
    if(i===undefined){host.notice('此块原文位置尚不能准确确认，请尝试块操作列表。');e.preventDefault();return}
    if(!row&&press?.kind==='exact'){
      const live=host.identity()
      if(!e.isTrusted||!owner||!live||!same(owner,press.owner)||!same(live,press.owner)||live.authoritySeq!==press.owner.authoritySeq||press.hit!==hit){e.preventDefault();host.notice('无法确认当前所选块。');return}
      const group=plainWholeGroup(model,press.selection,i)
      if(!group||owner.pane.children.length!==model.blocks.length||!verifyPlainParagraphSelection(owner.pane,model.source,group.selection,false)){e.preventDefault();host.notice('请完整选中连续普通段落后拖拽多块。');return}
      // A cached model for the same source may outlive a same-domain
      // authority receipt. Refresh only this group owner's sequence after
      // positively checking the newly pressed gesture, never its old one.
      if(owner.authoritySeq!==live.authoritySeq)owner={...owner,authoritySeq:live.authoritySeq}
      dragGroup=group;dragGroupOwner=press.owner
      anchor=group.selection.anchor<group.selection.focus?group.first:group.last
      focus=anchor===group.first?group.last:group.first
    }else{
      const {first,last}=bounds()
      if(!row||i<first||i>last)select(i,false,false)
    }
    if(model.blocks.slice(bounds().first,bounds().last+1).some(b=>!b.movable)){e.preventDefault();return}
    drag=true;dragItem=!dragGroup&&!row&&item?.root===hit?item:undefined;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('application/x-localmd-block','move')
    dragSourceIndex=i
    const selection=bounds(),chosen=model.blocks.slice(selection.first,selection.last+1)
    const roots=dragItem?[dragItem.item]:!dragGroup&&!row&&hit?[hit]:owner&&owner.mode!=='sv'&&owner.pane.children.length===model.blocks.length?Array.from(owner.pane.children).slice(selection.first,selection.last+1):[]
    if(!dragItem&&roots.length===chosen.length){
      dragRoots=new Set(roots);dragFirst=roots[0];dragLast=roots[roots.length-1]
    }
    ghost.show(roots,model.source.slice(chosen[0].start,chosen[chosen.length-1].end),e.dataTransfer,row?undefined:e.clientY)
    ghost.move(e.clientX,e.clientY)
  }
  // Direct list rows flow in source order. In a long list, blank space
  // (including the marker gutter) needs only its two nearest neighbours,
  // not a layout read for every sibling on every native dragover.
  function gapItem(list:Element,y:number){
    const items=list.children
    let lo=0,hi=items.length
    while(lo<hi){
      const mid=(lo+hi)>>>1
      if(items[mid]!.getBoundingClientRect().bottom<y)lo=mid+1;else hi=mid
    }
    let best:Element|null=null,distance=Infinity
    for(const item of [lo>0?items[lo-1]:undefined,items[lo]]){
      if(!item?.matches('li'))continue
      const r=item.getBoundingClientRect(),d=Math.max(r.top-y,y-r.bottom,0)
      if(r.height&&d<distance){best=item;distance=d}
    }
    return best
  }
  // The row determines *where* items are inserted vertically. Its width is
  // not the destination level: LI boxes omit their bullet/number gutter and
  // tables may shrink to their cells. Use the actual accepting list's box,
  // or the full content column for top-level drops (including panel rows).
  function paintDrop(rect:DOMRect,after:boolean,surface:HTMLElement|undefined,list?:Element){
    if(!surface){marker.hidden=true;return}
    const edge=after?rect.bottom:rect.top,box=surface.getBoundingClientRect()
    const clientLeft=box.left+surface.clientLeft,clientTop=box.top+surface.clientTop
    const topEdge=Math.max(0,clientTop),bottom=Math.min(innerHeight,clientTop+surface.clientHeight)
    const leftEdge=Math.max(0,clientLeft),rightEdge=Math.min(innerWidth,clientLeft+surface.clientWidth)
    const lane=list?list.getBoundingClientRect():contentLane(surface,box)
    const start=Math.max(leftEdge,lane.left),end=Math.min(rightEdge,lane.right)
    const hide=edge<topEdge||edge>bottom||bottom-topEdge<2||end<=start
    if(marker.hidden!==hide)marker.hidden=hide
    if(hide)return
    const left=start+'px',top=Math.min(edge,bottom-2)+'px',width=end-start+'px'
    if(marker.style.left!==left)marker.style.left=left
    if(marker.style.top!==top)marker.style.top=top
    if(marker.style.width!==width)marker.style.width=width
  }
  // This inexpensive preview is not a source proof. Cache the last hovered
  // root only during this gesture; runItem verifies both DOM/source indexes
  // after fresh() before a transaction can be applied.
  function transferPreview(from:ItemHit,to:Element){
    if(!model||!owner||from.path.length||from.root!==from.list||from.list.children.length<2||
       to===from.root||to.parentElement!==owner.pane||to.tagName!==from.root.tagName||
       owner.pane.children.length!==model.blocks.length)return false
    if(previewRoot===to)return previewAllowed
    previewRoot=to;previewAllowed=false
    const dst=Array.prototype.indexOf.call(owner.pane.children,to) as number
    return previewAllowed=canPreviewListItemTransfer(model,dragSourceIndex,from.index,dst)
  }
  function locateDrop(target:EventTarget|null,x:number,y:number,verify:boolean){
    const row=rowOf(target)
    if(dragItem){
      const hit=target instanceof Element?target:null,nearest=hit?.closest('li')??null
      let list=dragItem.list,item:Element|null=nearest,other:Element|undefined
      while(item&&item.parentElement!==list)item=item.parentElement?.closest('li')??null
      if(!item&&hit===list)item=gapItem(list,y)
      if(!item){
        const candidate=direct(hit)
        if(!candidate||!transferPreview(dragItem,candidate))return false
        list=candidate;other=candidate
        // Cross-list transfer currently accepts immediate root rows only.
        // Never turn a pointer on a deeper child into a move on its ancestor.
        item=nearest?.parentElement===list?nearest:hit===list?gapItem(list,y):null
      }
      if(!item||item.parentElement!==list)return false
      const rect=item.getBoundingClientRect(),after=y>rect.top+rect.height/2
      // The two edges of a source item (and the equivalent edges of its
      // neighbours) do not change its position. Do not advertise a no-op.
      if(!other&&(item===dragItem.item||(after?item.nextElementSibling===dragItem.item:item.previousElementSibling===dragItem.item)))return false
      if(verify){
        const i=Array.prototype.indexOf.call(list.children,item) as number
        if(i<0)return false
        const dest=i+(after?1:0)
        if(!other&&(dest===dragItem.index||dest===dragItem.index+1))return false
        before=dest;dropList=other
      }
      paintDrop(rect,after,host.pane(),list)
      return true
    }
    const el=row??fromSurface(target,x,y,true)
    if(!el||!model||row&&(!rows.contains(row)||panel.hidden))return false
    const rect=el.getBoundingClientRect(),after=y>rect.top+rect.height/2
    const {first,last}=bounds()
    const noChange=(dest:number)=>dest>=first&&dest<=last+1
    // Panel rows carry a UI index; for rich roots, use the source DOM
    // identities captured at dragstart. No scan, AST, or layout read here.
    if(row){
      const i=Number(row.dataset.index)
      if(!Number.isInteger(i)||i<0||i>=model.blocks.length||noChange(i+(after?1:0)))return false
    }else if(dragRoots?.has(el)||(after?dragFirst&&el.nextElementSibling===dragFirst:dragLast&&el.previousElementSibling===dragLast))return false
    // Resolve the DOM/source index from scratch on actual drop; never
    // commit a cached hover index, even if its painted edge was valid.
    if(verify){
      const i=row?Number(row.dataset.index):nodeIndex(el)
      if(i===undefined||i<0||i>=model.blocks.length)return false
      const dest=i+(after?1:0)
      if(noChange(dest))return false
      before=dest
    }
    paintDrop(rect,after,row?rows:host.pane())
    return true
  }
  function dragOver(e:DragEvent,verify=false){
    if(!drag||!active()||!model)return
    // Read target geometry before moving the preview: changing its crop
    // can affect layout. Native drop acceptance stays synchronous.
    dropPoint={x:e.clientX,y:e.clientY}
    if(locateDrop(e.target,e.clientX,e.clientY,verify)){
      e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect='move'
    }else {before=undefined;dropList=undefined;if(e.dataTransfer)e.dataTransfer.dropEffect='none';if(!marker.hidden)marker.hidden=true}
    ghost.move(e.clientX,e.clientY)
  }
  function refreshDrop(){
    if(!drag||!dropPoint||dropFrame)return
    dropFrame=requestAnimationFrame(()=>{
      dropFrame=0
      if(!drag||!dropPoint||!active())return
      const {x,y}=dropPoint
      // Scrolling can change the row under a stationary pointer. Re-hit-test
      // for visual feedback only; drop() still revalidates its own event.
      if(!locateDrop(document.elementFromPoint(x,y),x,y,false))marker.hidden=true
    })
  }
  function hook(on:boolean){
    listeners?.abort();listeners=undefined;cancelAnimationFrame(hoverFrame);hoverFrame=0
    if(!on){launch.remove();reset();return}
    listeners=new AbortController();const opt={capture:true,signal:listeners.signal}
    document.addEventListener('pointermove',pointer,{...opt,passive:true})
    document.addEventListener('pointerout',e=>{if(!e.relatedTarget&&!drag&&!e.buttons)unhover()},opt)
    document.addEventListener('keydown',key,opt)
    document.addEventListener('dragstart',dragStart,opt)
    document.addEventListener('dragover',dragOver,opt)
    document.addEventListener('dragend',stopDrag,opt)
    document.addEventListener('dragleave',e=>{if(drag&&!e.relatedTarget){dropPoint=undefined;marker.hidden=true;ghost.leave()}},opt)
    document.addEventListener('pointerdown',e=>{
      resumeHover=false
      if(drag)stopDrag()
      rangePress=undefined;groupPress=captureGroupPress(e)
      if(panel.hidden||panel.contains(e.target as Node)||e.target===launch)return
      if(e.button===0&&e.shiftKey&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&owner?.mode!=='sv'&&fresh()){
        const block=direct(e.target),i=nodeIndex(block)
        if(i!==undefined){rangePress=block;e.preventDefault();e.stopImmediatePropagation();select(i,true);return}
      }
      reset()
    },opt)
    // Chromium still emits a click after a cancelled pointerdown. Do not
    // hand this consumed range gesture to Vditor: its native click obtains
    // the editor range again and steals focus from the selected panel row.
    document.addEventListener('click',e=>{
      const pressed=rangePress;rangePress=undefined
      if(!pressed||panel.hidden||e.button!==0||e.detail===0||direct(e.target)!==pressed)return
      e.preventDefault();e.stopImmediatePropagation()
      if(!rows.contains(document.activeElement))(rows.children[focus] as HTMLElement)?.focus({preventScroll:true})
    },opt)
    document.addEventListener('pointerup',()=>{groupPress=undefined},opt)
    document.addEventListener('pointercancel',()=>{rangePress=undefined;groupPress=undefined},opt)
    document.addEventListener('compositionstart',()=>reset(),opt)
    document.addEventListener('scroll',e=>{if(drag)refreshDrop();else if(!panel.contains(e.target as Node))refreshHover()}, {...opt,passive:true})
    window.addEventListener('blur',e=>{if(e.target===window)reset()},opt);window.addEventListener('resize',()=>{positionPanel();refreshHover();ghost.resize();refreshDrop()},opt);window.addEventListener('localmd:document-layout',()=>{positionPanel();refreshHover();ghost.resize();refreshDrop()},opt)
  }
  function sync(){
    if(!visible()){launch.remove();reset();return}
    // A pending disk observation can temporarily suspend history commands
    // without changing edit ownership or text. Keep the view/selection,
    // abort a drag and disable every command until fresh authority returns.
    // Source adoption and hard mount/lease changes still reset the view.
    if(!active()){
      // The host may pause commands for a conditional disk read while a
      // saved draft is being observed. Do not strand a stationary pointer
      // in the now empty grip gutter after that check completes.
      const restore=panel.hidden&&!drag&&(resumeHover||!grip.hidden&&!!hover)
      unhover();resumeHover=restore;stopDrag()
    }else if(resumeHover){
      resumeHover=false
      if(panel.hidden&&!drag)placeGrip(document.elementFromPoint(pointerX,pointerY))
    }
    launch.disabled=!active()&&panel.hidden
    if(!panel.hidden)syncActions()
    const bar=root.querySelector<HTMLElement>('.vditor-toolbar')
    if(bar&&launch.parentElement!==bar)bar.append(launch)
  }
  function drop(e:DragEvent){
    if(!drag&&!e.dataTransfer?.types.includes('application/x-localmd-block'))return false
    e.preventDefault();e.stopImmediatePropagation()
    try{
      before=undefined;dropList=undefined;dragOver(e,true)
      const dest=before,item=dragItem;if(dest!==undefined){if(dragGroup){if(e.isTrusted)runGroup(dest);}else if(item)runItem(item,dest,dropList);else run({type:'move',before:dest})}
    }finally{stopDrag();refreshHover()}
    return true
  }
  return {sync,reset,drop,copyTo,actions:{enabled:active,open:()=>{if(active())show()}},setEnabled(value:boolean){if(value!==enabled){enabled=value;hook(value)}sync()}}
}
