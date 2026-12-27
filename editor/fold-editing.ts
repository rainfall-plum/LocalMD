// A fold is still a real list item. Chromium's native deleteSelection skips
// display:none bodies and can therefore remove an entire unseen subtree when
// joining visible lines. Keep the native path for ordinary lists and text.
import {richInlineBlockAt} from './edit-context-rich'
import {decisionConsumes,type CommandDecision} from './edit-command'
type FoldShape={li:HTMLElement;head:HTMLElement;anchor:Text;token:HTMLElement;bodies:HTMLElement[]}
type Fold=FoldShape&{key:string}
type TitleRow=Pick<FoldShape,'li'|'head'|'anchor'>&{bodies?:HTMLElement[]}
interface Context{
  enabled:()=>boolean;pane:()=>HTMLElement|null;hasEntries:()=>boolean
  lookup:(li:HTMLElement)=>Fold|undefined;titleAtCaret:(li:HTMLElement)=>FoldShape|undefined;hasClosed:()=>boolean;closed:()=>Fold[]
  hint:(message:string)=>void;reveal:(row:Fold)=>void;clearDecoration:(row:Fold)=>void;commit:(mutate:()=>void)=>void
}
const prefix=(n:Text)=>n.data.match(/^[\s\u200b]*/u)?.[0].length??0
const elem=(n:Node)=>n instanceof Element?n:n.parentElement
const structural=(e:Element)=>e.matches('wbr,.vditor-ir__marker,[data-type=heading-marker]')
function atStart(row:TitleRow,range:Range){
  // Home/ArrowUp can place a Chromium caret in the zero-width text before the
  // hidden marker, especially with an IR heading or bold title.
  return range.comparePoint(row.anchor,prefix(row.anchor))>=0
}
function atEnd(row:FoldShape,range:Range){
  const tail=range.cloneRange()
  if(row.head===row.li)tail.setEndBefore(row.bodies[0]);else tail.setEnd(row.head,row.head.childNodes.length)
  if(tail.collapsed)return true
  const fragment=tail.cloneContents()
  for(const e of fragment.querySelectorAll('.vditor-ir__marker,wbr'))e.remove()
  return !fragment.textContent?.replace(/[\u200b\n]/g,'')&&!fragment.querySelector('img,br,input,video,math')

}
function onTitle<T extends TitleRow>(row:T|undefined,n:Node):row is T{
  if(!row||!row.head.contains(n))return false
  if(row.head!==row.li)return true
  let direct=n
  while(direct!==row.li&&direct.parentNode!==row.li&&direct.parentNode)direct=direct.parentNode
  // The freshly rendered LI may not yet carry presentation attributes.
  // The parsed fold's actual direct bodies, not just their decorations,
  // prove where its title ends.
  return !(direct instanceof HTMLElement&&(row.bodies?.includes(direct)||direct.hasAttribute('data-lmd-fold-body')))
}
function onTitlePoint<T extends FoldShape>(row:T|undefined,node:Node,offset:number):row is T{
  if(!onTitle(row,node))return false
  if(row.head!==row.li||node!==row.li)return true
  const boundary=Array.prototype.indexOf.call(row.li.childNodes,row.bodies[0])
  return boundary>=0&&offset<=boundary
}
function enterStateKnown(row:FoldShape,pane:HTMLElement,ctx:Context){
  const state=row.li.dataset.lmdFold
  if(state==='open')return true
  if(state==='closed'&&row.bodies.every(body=>body.hasAttribute('data-lmd-fold-body')))return true
  if(!state){
    if(!ctx.hasClosed())return true
    // No undecorated LI may borrow a closed identity from a detached row.
    // If all known closed folds are other live nodes in this same pane,
    // this exact newly parsed title can safely use the default open state.
    const closed=ctx.closed()
    if(closed.length&&closed.every(prior=>prior.li!==row.li&&pane.contains(prior.li)))return true
  }
  return false
}
// Do not walk/serialize siblings on a key inside a text node. On a block
// boundary, follow only its structural edge, never all the items in a list.
function neighbor(r:Range,pane:HTMLElement,back:boolean):Node|null{
  let n:Node|null=r.startContainer
  if(n instanceof Text&&(back?r.startOffset>0:r.startOffset<n.length))return null
  if(n instanceof Element){
    const child=n.childNodes[r.startOffset-(back?1:0)]
    if(child)return child
  }
  while(n&&n!==pane){
    let side:Node|null=back?n.previousSibling:n.nextSibling
    while(side&&(side instanceof Text?!side.data.replace(/\u200b/g,''):side instanceof Element&&structural(side)))side=back?side.previousSibling:side.nextSibling
    if(side)return side
    n=n.parentNode
  }return null
}
function adjacentFold(n:Node|null,back:boolean,ctx:Context):Fold|undefined{
  while(n instanceof HTMLElement){
    const row=n.tagName==='LI'&&ctx.lookup(n)
    if(row&&(!back||n.dataset.lmdFold==='closed'))return row
    let edge=back?n.lastChild:n.firstChild
    while(edge&&(edge instanceof Text?!edge.data.trim():edge instanceof Element&&structural(edge)))edge=back?edge.previousSibling:edge.nextSibling
    n=edge
  }
}
// Only descend the nearest editable edge. Never scan the descendants of a
// folded block, preview widget or hidden Markdown delimiter.
function edgeText(node:Node|null,back=false):Text|null{
  if(node instanceof Text)return node.data.replace(/\u200b/g,'')?node:null
  if(!(node instanceof Element)||node.matches('[contenteditable=false],[data-lmd-fold-token],li[data-lmd-fold=closed] > [data-lmd-fold-body]')||structural(node))return null
  for(let n=back?node.lastChild:node.firstChild;n;n=back?n.previousSibling:n.nextSibling){
    const found=edgeText(n,back);if(found)return found
  }
  return null
}
function removeMarker(row:Fold,s:Selection){
  // Remove only the hidden marker and the separator preceding the real title,
  // not any child list/block or inline formatting surrounding title text.
  const walk=(n:Node):boolean=>{
    if(n instanceof Text){if(n===row.anchor){n.deleteData(0,prefix(n));return true}
      if(!n.data.replace(/[\s\u200b]/gu,''))n.data='';return false}
    if(n instanceof Element&&structural(n))return false
    for(const c of n.childNodes)if(walk(c))return true
    return false
  }
  let next=row.token.nextSibling;row.token.remove()
  while(next&&!row.bodies.includes(next as HTMLElement)){if(walk(next))break;next=next.nextSibling}
  s.collapse(row.anchor,0)
}
// Range splitting balances HTML elements, but does not balance the literal
// marker spans IR uses inside them (e.g. **, [, ](url)). Keep the wrappers
// for both halves without reparsing/replacing the other items or descendants.
function splitSuffix(rest:Range,head:HTMLElement){
  const suffix=rest.cloneContents()
  const owners:HTMLElement[]=[],copies:HTMLElement[]=[]
  for(let el=elem(rest.startContainer);el&&el!==head;el=el.parentElement){
    if(el.matches('.vditor-ir__node'))owners.push(el as HTMLElement)
  }
  if(owners.length){
    const first=document.createTreeWalker(suffix,NodeFilter.SHOW_TEXT).nextNode()
    for(let el=first?elem(first):null;el;el=el.parentElement){
      if(el.matches('.vditor-ir__node'))copies.push(el as HTMLElement)
    }
    const pairs=owners.map((owner,i)=>{
      const child=Array.from(owner.childNodes).find(c=>c.contains(rest.startContainer))
      const before:Node[]=[],after:Node[]=[]
      if(!child||copies[i]?.dataset.type!==owner.dataset.type)return
      for(let n=child.previousSibling;n;n=n.previousSibling)before.unshift(n)
      for(let n=child.nextSibling;n;n=n.nextSibling)after.push(n)
      if(!before.length||!after.length||![...before,...after].every(n=>n instanceof Element&&structural(n)))return
      return {owner,copy:copies[i],before:before.map(n=>n.cloneNode(true)),after:after.map(n=>n.cloneNode(true))}
    })
    // When the caret is in source punctuation or a non-text widget there
    // is no verified split: start a blank child, retaining that title whole.
    if(copies.length!==owners.length||pairs.some(v=>!v))return
    rest.deleteContents()
    for(const pair of pairs)if(pair){pair.owner.append(...pair.after);pair.copy.prepend(...pair.before)}
  }else rest.deleteContents()
  return suffix
}
// Adjacent Text nodes under one inline parent may be shards of a single
// formatted run (native editing and history bookmarks both create these).
// Never use equal markup alone: crossing an actual element is a real boundary.
function sameTitleRun(a:Text,b:Node){
  if(!(b instanceof Text)||a.parentNode!==b.parentNode)return false
  for(let next:Node|null=a;next instanceof Text;next=next.nextSibling)if(next===b)return true
  return false
}
function titleOffsets(row:FoldShape,target:Range){
  const measure=document.createRange();measure.setStart(row.head,0);measure.setEnd(target.startContainer,target.startOffset)
  const selected=target.toString(),a=measure.toString().length,b=a+selected.length
  return ()=>{
    if(row.head.contains(target.commonAncestorContainer)&&target.toString()===selected)return target
    const r=document.createRange(),w=document.createTreeWalker(row.head,NodeFilter.SHOW_TEXT)
    let offset=0,start=false,node:Node|null
    while(node=w.nextNode()){
      if(row.bodies.some(x=>x.contains(node)))break
      const next=offset+(node as Text).length
      if(!start&&next>=a){r.setStart(node,a-offset);start=true}
      if(start&&next>=b){r.setEnd(node,b-offset);return r.toString()===selected?r:null}
      offset=next
    }
    return null
  }
}
function splitTitle(row:FoldShape,s:Selection,r:Range){
  const firstPosition=atStart(row,r)
  const closed=row.li.dataset.lmdFold==='closed'
  const first=row.bodies[0], child=!firstPosition&&!closed
  // A title Enter never moves existing children to a different owner. In an
  // expanded fold it starts the first child; collapsed it starts a sibling.
  const asItem=!child||first.matches('ul,ol')
  const next=document.createElement(asItem?'li':'p')
  if(asItem)next.setAttribute('data-marker',child?(first.getAttribute('data-marker')??'-'):(row.li.getAttribute('data-marker')??'-'))
  else next.setAttribute('data-block','0')
  const storage=asItem&&((child?first:row.li.parentElement)?.getAttribute('data-tight')==='false')?document.createElement('p'):next
  if(storage!==next){storage.setAttribute('data-block','0');next.append(storage)}
  const rest=r.cloneRange()
  if(row.head===row.li)rest.setEndBefore(first);else rest.setEnd(row.head,row.head.childNodes.length)
  if(!firstPosition&&!atEnd(row,r)){
    const suffix=splitSuffix(rest,row.head);if(suffix)storage.append(suffix)
  }
  if(!storage.firstChild)storage.append(document.createTextNode('\u200b'))
  if(firstPosition)row.li.before(next)
  else if(!child)row.li.after(next)
  else if(asItem)first.prepend(next)
  else first.before(next)
  const walk=document.createTreeWalker(storage,NodeFilter.SHOW_TEXT)
  let firstText:Node|null
  while((firstText=walk.nextNode())&&elem(firstText)?.closest('.vditor-ir__marker')){}
  s.collapse(firstText??storage,0)
}
// Internal plan lives only for the current synchronous owner invocation.
// The effect on a rejected command is UI-only (a hint or reveal), never a
// second text operation or a deferred native beforeinput handler.
type FoldEnterPlan=Readonly<{row:FoldShape;selection:Selection}&(
  {kind:'split';range:Range}|{kind:'replace';restore:()=>Range|null})>
type FoldEnterResolution=Readonly<{decision:CommandDecision<FoldEnterPlan>;effect?:()=>void}>
const delegateFold=():FoldEnterResolution=>({decision:{kind:'delegateNative'}})
const rejectedFold=(reason:string,effect:()=>void):FoldEnterResolution=>({decision:{kind:'rejected',owner:'fold',reason,consume:true},effect})
const splitFold=(plan:FoldEnterPlan):FoldEnterResolution=>({decision:{kind:'mutation',owner:'fold',command:plan.kind==='replace'?'fold.replaceAndSplitTitle':'fold.splitTitle',plan,consume:true}})

export function bindFoldEditing(root:HTMLElement,ctx:Context){
  let suppressRepeat=''
  function planProtection(p:HTMLElement,r:Range):FoldEnterResolution{
    if(r.collapsed||r.startContainer===r.endContainer)return delegateFold()
    const a=r.startContainer,b=r.endContainer
    const inline=richInlineBlockAt(a)
    // The editable pane itself is PRE; only bypass an actual inline block.
    if(inline&&inline!==p&&p.contains(inline)&&inline.contains(b))return delegateFold()
    if(ctx.hasClosed()){
      const touched=ctx.closed().filter(row=>row.bodies.some(body=>r.intersectsNode(body)))
      if(touched.length)return rejectedFold('hidden-fold-selection',()=>{touched.forEach(ctx.reveal);ctx.hint('已展开选区中的折叠内容，请核对后再编辑。')})
    }
    // A native rich join from a fold title into its body can consume the first
    // visible marker of an *unselected* child. Look only at the endpoint
    // ancestors. Plain sibling items, one title, and wholly selected folds
    // between two outside positions retain their normal selection behavior.
    const seen=new Set<HTMLElement>()
    for(const n of [a,b])for(let li=elem(n)?.closest<HTMLElement>('li');li&&p.contains(li)&&!seen.has(li);li=li.parentElement?.closest<HTMLElement>('li')){
      seen.add(li)
      const row=ctx.lookup(li);if(!row)continue
      const token=row.token,first=onTitle(row,a),last=onTitle(row,b)
      if(first&&last)continue
      if(first||last||r.intersectsNode(token)){
        return rejectedFold('cross-fold-selection',()=>ctx.hint('未修改原文：选区跨越折叠标题和正文，请分段编辑或切到分屏编辑原文。'))
      }
    }
    return delegateFold()
  }
  // The existing selection owner also protects cut, delete, Tab and soft
  // Enter. Rejection may reveal hidden *view* state, but never commits text.
  function protectedRange(p:HTMLElement,r:Range){
    return applyEnterDecision(planProtection(p,r))
  }
  function protectSelection(e:Event){
    if(!ctx.hasEntries()||!e.cancelable||!ctx.enabled())return false
    const s=root.ownerDocument.getSelection()
    if(!s||s.isCollapsed||s.rangeCount!==1||!(e.target instanceof Node)||
       e.target instanceof Element&&e.target.closest('input,textarea'))return false
    const r=s.getRangeAt(0),p=ctx.pane()
    return !!p?.isContentEditable&&p.contains(e.target)&&p.contains(r.commonAncestorContainer)&&protectedRange(p,r)
  }
  // Enter can arrive before the animation-frame fold registry catches up
  // with a replaced LI. Only inspect its exact local title candidate.
  function planEnter(p:HTMLElement,s:Selection,r:Range):FoldEnterResolution{
    const n=r.startContainer,parent=elem(n)?.closest<HTMLElement>('li')
    if(!s.isCollapsed){
      const protection=planProtection(p,r)
      if(decisionConsumes(protection.decision))return protection
      const row=parent?ctx.titleAtCaret(parent):undefined
      if(onTitlePoint(row,n,r.startOffset)&&onTitlePoint(row,r.endContainer,r.endOffset)){
        if(!enterStateKnown(row,p,ctx))return rejectedFold('unknown-fold-state',()=>ctx.hint('折叠状态正在更新，原文未修改；请稍后再按 Enter。'))
        const first=r.cloneRange(),last=r.cloneRange();first.collapse(true);last.collapse(false)
        if(atStart(row,first)&&atEnd(row,last))return splitFold({kind:'split',row,selection:s,range:last})
        // Replacing a selection wholly within a text run is one split/undo.
        // Do not fragment Markdown formatting tokens in a mixed selection.
        if(n instanceof Text&&sameTitleRun(n,r.endContainer)){
          const wanted=r.cloneRange()
          wanted.setStart(n,Math.max(r.startOffset,n===row.anchor?prefix(n):0))
          return splitFold({kind:'replace',row,selection:s,restore:titleOffsets(row,wanted)})
        }
        return rejectedFold('mixed-title-format',()=>ctx.hint('选区跨越了折叠标题中的不同格式。请缩小选区，或在分屏中编辑原文。'))
      }
      const last=elem(r.endContainer)?.closest<HTMLElement>('li')
      const endRow=last===parent?row:last?ctx.titleAtCaret(last):undefined
      if(onTitlePoint(row,n,r.startOffset)||onTitlePoint(endRow,r.endContainer,r.endOffset))
        return rejectedFold('cross-fold-selection',()=>ctx.hint('未修改原文：选区跨越折叠标题和正文，请分段编辑或切到分屏编辑原文。'))
      return delegateFold()
    }
    const row=parent?ctx.titleAtCaret(parent):undefined
    if(!onTitlePoint(row,n,r.startOffset))return delegateFold()
    if(!enterStateKnown(row,p,ctx))return rejectedFold('unknown-fold-state',()=>ctx.hint('折叠状态正在更新，原文未修改；请稍后再按 Enter。'))
    return splitFold({kind:'split',row,selection:s,range:r})
  }
  function applyEnterDecision(resolution:FoldEnterResolution){
    const {decision}=resolution
    if(decision.kind==='mutation'){
      const plan=decision.plan
      // Keep the pre-history target witness; undo bookmarking can replace
      // text shards, so restoration stays inside the existing commit.
      ctx.commit(()=>{
        if(plan.kind==='split'){splitTitle(plan.row,plan.selection,plan.range);return}
        const edit=plan.restore()
        if(!edit){ctx.hint('标题选区已变化。请重新选择后再试。');return}
        edit.deleteContents();edit.collapse(true);splitTitle(plan.row,plan.selection,edit)
      })
    }else if(decisionConsumes(decision))resolution.effect?.()
    return decisionConsumes(decision)
  }
  function handle(action:'enter'|'delete'|'back',event:Event){
    if(!ctx.enabled()||!event.cancelable||(action!=='enter'&&!ctx.hasEntries()))return false
    const s=root.ownerDocument.getSelection()
    if(!s||s.rangeCount!==1||!s.anchorNode)return false
    const p=ctx.pane(),r=s.getRangeAt(0),n=r.startContainer
    if(!p?.isContentEditable||!(event.target instanceof Node)||!p.contains(event.target)||!p.contains(r.commonAncestorContainer))return false
    if(action==='enter')return applyEnterDecision(planEnter(p,s,r))
    if(!s.isCollapsed){
      if(protectedRange(p,r))return true
      const parent=elem(n)?.closest<HTMLElement>('li'),row=parent?ctx.lookup(parent):undefined
      if(onTitle(row,n)&&onTitle(row,r.endContainer)){
        const first=r.cloneRange(),last=r.cloneRange();first.collapse(true);last.collapse(false)
        if(atStart(row,first)&&atEnd(row,last)){
          ctx.hint('折叠标题不能为空。可直接输入新标题，或在展开标题开头按退格键转为普通列表。');return true
        }
      }
      return false
    }
    const li=elem(n)?.closest<HTMLElement>('li')
    const row=li?ctx.lookup(li):undefined
    if(onTitle(row,n)){
      const start=atStart(row,r)
      if(start&&action==='back'){
        if(row.li.dataset.lmdFold==='closed')ctx.reveal(row)
        else ctx.commit(()=>{ctx.clearDecoration(row);removeMarker(row,s)})
        return true
      }
      if(action==='delete'&&(!(n instanceof Text)||r.startOffset===n.length)&&atEnd(row,r)){
        if(row.li.dataset.lmdFold==='closed')ctx.reveal(row)
        else {const child=edgeText(row.bodies[0]);if(child)s.collapse(child,prefix(child))}
        return true
      }
    }
    const back=action==='back'
    if(n instanceof Text&&(back?r.startOffset>0:r.startOffset<n.length))return false
    if(back&&n instanceof Text){
      const body=elem(n)?.closest<HTMLElement>('ul[data-lmd-fold-body],ol[data-lmd-fold-body]')
      const owner=body?.parentElement?ctx.lookup(body.parentElement):undefined
      if(owner&&owner.bodies[0]===body&&edgeText(body)===n){
        const last=edgeText(owner.head===owner.li?body.previousSibling:owner.head,true)??owner.anchor
        s.collapse(last,last.length);return true
      }
    }
    const adjacent=adjacentFold(neighbor(r,p,back),back,ctx)
    if(!adjacent)return false
    if(adjacent.li.dataset.lmdFold==='closed')ctx.reveal(adjacent)
    else s.collapse(adjacent.anchor,prefix(adjacent.anchor))
    return true
  }
  function normalizeTitleStart(left:boolean,e:KeyboardEvent){
    if(!ctx.hasEntries()||!ctx.enabled())return
    const s=root.ownerDocument.getSelection()
    if(!s?.isCollapsed||s.rangeCount!==1||!s.anchorNode||!(e.target instanceof Node)||!ctx.pane()?.contains(e.target))return
    const li=elem(s.anchorNode)?.closest<HTMLElement>('li'),row=li?ctx.titleAtCaret(li):undefined
    if(!onTitle(row,s.anchorNode)||!atStart(row,s.getRangeAt(0)))return
    if(left)s.collapse(row.li,0) // let native ArrowLeft cross to the preceding item
    else if(s.anchorNode!==row.anchor||s.anchorOffset!==prefix(row.anchor))s.collapse(row.anchor,prefix(row.anchor))
  }
  root.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229||e.altKey||e.ctrlKey||e.metaKey)return
    // Vditor handles Tab/Shift+Enter directly in keydown, before beforeinput.
    if((e.key==='Tab'||e.shiftKey&&e.key==='Enter')&&protectSelection(e)){e.preventDefault();e.stopImmediatePropagation();return}
    if(e.shiftKey)return
    if(e.key==='ArrowLeft')normalizeTitleStart(true,e)
    const action=e.key==='Enter'?'enter':e.key==='Delete'?'delete':e.key==='Backspace'?'back':null
    if(action&&((e.repeat&&suppressRepeat===e.key)||handle(action,e))){
      suppressRepeat=action==='enter'?'':e.key;e.preventDefault();e.stopImmediatePropagation()
    }
  },true)
  root.addEventListener('keyup',e=>{
    suppressRepeat=''
    if(!e.isComposing&&!e.shiftKey&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&(e.key.startsWith('Arrow')||e.key==='Home'))normalizeTitleStart(false,e)
  },true)
  window.addEventListener('blur',()=>{suppressRepeat=''})
  root.addEventListener('cut',e=>{if(protectSelection(e)){e.preventDefault();e.stopImmediatePropagation()}},true)
  root.addEventListener('beforeinput',e=>{
    if(e.isComposing)return
    const act=e.inputType==='insertParagraph'?'enter':/^(deleteContent|deleteWord|deleteSoftLine|deleteHardLine)Backward$/.test(e.inputType)?'back':/^(deleteContent|deleteWord|deleteSoftLine|deleteHardLine)Forward$/.test(e.inputType)?'delete':null
    if(act?handle(act,e):/^(insert|delete)/.test(e.inputType)&&protectSelection(e)){e.preventDefault();e.stopImmediatePropagation()}
  },true)
  return protectSelection
}
