import { editCapability, type Confidence, type ContextKind, type DomPoint, type EditContext,
  type EditGuards, type EditMode, type EditSelection, type EventOwner, type ProtectedSelection } from './edit-context'

const elementOf=(node:Node)=>node.nodeType===Node.ELEMENT_NODE?node as Element:node.parentElement
const heading='h1,h2,h3,h4,h5,h6'
const painted='.vditor-wysiwyg__preview,.vditor-ir__preview'
const realPre='pre.vditor-wysiwyg__pre,pre.vditor-ir__marker--pre'
const foldBody='[data-lmd-fold-body]'
const folded='[data-lmd-fold]'
const control='input,textarea,select'
const toolbar='.vditor-toolbar,.vditor-panel--none,.vditor-hint,.lmd-slash'

// Exact former inline-block predicate in fold selection protection. Do not
// substitute the broader semantic RichEndpoint.block or inspect its siblings.
export const richInlineBlockAt=(node:Node)=>(node instanceof Element?node:node.parentElement)?.closest('p,h1,h2,h3,h4,h5,h6,td,th,pre')

type NativeAncestors=Readonly<{code:Element|null; cell:Element|null}>

// Legacy structural eligibility is deliberately NOT the general ContextKind.
// A list under an outer quote is eligible; a quote INSIDE the nearest LI is
// not. Keep the exact old relative-owner and contenteditable checks.
export function richListItemAt(node:Node):Element|null {
  const el=elementOf(node),li=el?.closest('li')
  if(!li||!li.isContentEditable)return null
  const owner=el?.closest('pre,table,blockquote,details,input,textarea,button,[contenteditable="false"]')
  return owner&&li.contains(owner)?null:li
}

// Native literal '>' typing only acts on the direct primary label. This is
// intentionally narrower than all UI-visible text in a list primary block.
export function richListPrimaryLabel(pane:HTMLElement,node:Node):Element|undefined {
  const label=node instanceof Text?node.parentElement:node instanceof Element?node:null
  const li=label?.closest('li')
  if(!label||!li||!pane.contains(li)||
      (label!==li && !(label.tagName==='P'&&label.parentElement===li&&!label.previousElementSibling)))return
  return label
}

export type RichProjection = 'content'|'syntaxMarker'|'paintedPreview'|'nonEditable'|'unknown'
export type RichEndpoint = Readonly<{
  kind:ContextKind; ancestors:readonly ContextKind[]; confidence:Confidence
  node:Node; native:NativeAncestors
  projection:RichProjection; owner:Element|null; block:Element|null; listItem:Element|null; listParent:Element|null
  code:Element|null; fence:Element|null; cell:Element|null; fold:Element|null
  listDepth:number; closedFoldBody:boolean; undecoratedFold:boolean; nonEditable:boolean
}>
type RichSelection=Extract<EditSelection,{kind:'rich'}>
export type RichEditContext=EditContext & Readonly<{
  mode:Exclude<EditMode,'sv'>; pane:HTMLElement
  start:RichEndpoint|null; end:RichEndpoint|null
  sameBlock:boolean; sameListItem:boolean; sameListParent:boolean; sameCode:boolean; sameCell:boolean
}>
type Options=Readonly<{
  mode:Exclude<EditMode,'sv'>; pane:HTMLElement; target:EventTarget|null
  guards?:EditGuards; selection?:Selection|null; docId?:string; sourceRevision?:number; epoch?:number
}>

function directChild(el:Element,ancestor:Element):Element {
  let child=el
  while(child!==ancestor&&child.parentElement&&child.parentElement!==ancestor)child=child.parentElement
  return child
}
function listRole(li:Element,within:Element):ContextKind {
  const child=directChild(within,li)
  if(child!==li&&(child.matches('ul,ol,blockquote,table,pre,div,details,'+foldBody)||
      child.matches('p,'+heading)&&child!==li.firstElementChild))return 'listChild'
  return li.matches('li.vditor-task')?'task':'listMain'
}
// Newly replaced LI can precede the decoration animation frame. A leading
// code token is only a possible fold, never sufficient proof of membership.
// Inspect a fixed number of local marker children; do not scan the subtree.
function possibleUndecoratedFold(li:Element):boolean {
  if(li.parentElement?.tagName!=='UL'||li.matches('li.vditor-task'))return false
  const first=li.firstElementChild
  const head=first?.matches('p,'+heading)?first:li
  let candidate=head.firstElementChild,budget=4
  while(candidate?.matches('wbr,[data-type="heading-marker"]')&&budget--)candidate=candidate.nextElementSibling
  if(!candidate?.matches('code,[data-type="code"]'))return false
  let code:Element|null=candidate.matches('code')?candidate:candidate.firstElementChild
  budget=4
  while(code&&!code.matches('code')&&budget--)code=code.nextElementSibling
  if(!code?.matches('code'))return true
  const text=code.firstChild
  if(!(text instanceof Text)||text.nextSibling)return true
  return text.length<=24&&text.data.replace(/\u200b/g,'')==='lmd:toggle'
}
function projectionOf(chain:readonly Element[]):RichProjection {
  if(chain.some(el=>el.matches(painted)))return 'paintedPreview'
  if(chain.some(el=>el.matches('[contenteditable="false"]')))return 'nonEditable'
  if(chain.some(el=>el.matches('.vditor-ir__marker:not(.vditor-ir__marker--pre),[data-type="heading-marker"],[data-type="heading-id"],wbr,[data-lmd-fold-token]')))
    return 'syntaxMarker'
  return 'content'
}

// Inspect only the endpoint's chain. MODE ROOTS are PRE in BOTH rich modes;
// never classify the root itself as fenced code. Do not scan siblings,
// serialize DOM, invoke Lute, or infer a Markdown byte/source position.
export function readRichEndpoint(pane:HTMLElement,node:Node):RichEndpoint|null {
  const el=elementOf(node)
  if(!el||!pane.isConnected||!el.isConnected||!pane.contains(el))return null
  const chain:Element[]=[]
  for(let parent:Element|null=el;parent&&parent!==pane;parent=parent.parentElement)chain.unshift(parent)
  const ancestors:ContextKind[]=[]
  let owner:Element|null=null,listItem:Element|null=null,cell:Element|null=null,fence:Element|null=null,code:Element|null=null,fold:Element|null=null
  let listDepth=0,closedFoldBody=false,undecoratedFold=false,block:Element|null=null,foldToken=false
  const add=(kind:ContextKind,element:Element)=>{ancestors.push(kind);owner=element}
  for(const part of chain){
    if(part.matches('p,li,td,th,blockquote,'+heading+','+realPre+','+painted))block=part
    if(part.matches('[data-lmd-fold-token]'))foldToken=true
    if(part.matches('li')){
      listDepth++
      listItem=part
      add(listRole(part,el),part)
      if(part.matches(folded)){
        fold=part
        const body=directChild(el,part).matches(foldBody)
        add(body?'foldChild':'foldTitle',part)
        if(body&&part.getAttribute('data-lmd-fold')==='closed')closedFoldBody=true
      }else if(possibleUndecoratedFold(part))undecoratedFold=true
    }else if(part.matches('blockquote'))add('quote',part)
    else if(part.matches('td,th')){cell=part;add('tableCell',part)}
    else if(part.matches('[data-type="code-block"]')){
      fence=part;add('codeFence',part)
    }else if(part.matches('pre')&&!fence||part.matches('details,summary,[data-type=html-block],[data-type=math-block],[data-type=math]')){
      // A malformed/unowned PRE doesn't become a proved fence from class alone.
      add('unknown',part)
    }else if(part.matches('code,[data-type="code"]')&&!foldToken){
      if(part.matches('code'))code=part
      if(!fence&&!ancestors.includes('unknown')&&!ancestors.includes('inlineCode'))add('inlineCode',part)
    }else if(part.matches('img,span.vditor-ir__node[data-type="img"]')){
      if(ancestors.at(-1)!=='image')add('image',part)
    }else if(part.matches(heading))add('heading',part)
    else if(part.matches('p')&&!ancestors.length)add('paragraph',part)
  }
  const kind=ancestors.includes('unknown')?'unknown':ancestors.at(-1)??'unknown'
  const projection=projectionOf(chain)
  const nonEditable=projection==='nonEditable'||projection==='paintedPreview'
  const confidence:Confidence=kind==='unknown'||projection==='syntaxMarker'||undecoratedFold||!!fence&&!chain.some(part=>part.matches(realPre+','+painted))?'ambiguous':'exact'
  // Clipboard owners require the exact legacy closest() evidence, even in
  // malformed or semantically unknown DOM. This differs from code/fence roles.
  const native={code:el.closest('code'),cell:el.closest('td,th')}
  return {kind,ancestors,confidence,node,native,projection,owner,block,listItem,listParent:listItem?.parentElement??null,
    code,fence,cell,fold,listDepth,closedFoldBody,undecoratedFold,nonEditable}
}
function targetOwner(pane:HTMLElement,target:EventTarget|null):EventOwner {
  if(!(target instanceof Node))return 'outside'
  const el=elementOf(target)
  if(!el||!el.isConnected)return 'outside'
  if(el.closest(control))return 'nativeField'
  if(el.closest(painted)||el.closest('.vditor-preview'))return 'preview'
  if(el.closest(toolbar))return 'toolbar'
  if(el.closest('button'))return 'nativeField'
  return pane.isConnected&&pane.contains(el)?'editor':'outside'
}
const point=(node:Node,offset:number):DomPoint=>({node,offset})
function richSelection(pane:HTMLElement,s:Selection|null):RichSelection|null {
  if(!s||s.rangeCount!==1||!s.anchorNode||!s.focusNode||
     !pane.contains(s.anchorNode)||!pane.contains(s.focusNode))return null
  const r=s.getRangeAt(0)
  if(!pane.contains(r.startContainer)||!pane.contains(r.endContainer))return null
  return {kind:'rich',anchor:point(s.anchorNode,s.anchorOffset),focus:point(s.focusNode,s.focusOffset),
    start:point(r.startContainer,r.startOffset),end:point(r.endContainer,r.endOffset),collapsed:r.collapsed,
    direction:r.collapsed?'none':s.anchorNode===r.startContainer&&s.anchorOffset===r.startOffset?'forward':'backward'}
}
function exactImage(selection:RichSelection):Element|null {
  // selectNode(img) exposes two offsets of its parent, not points in the IMG.
  const {start,end}=selection
  if(start.node!==end.node||end.offset-start.offset!==1||!(start.node instanceof Element))return null
  const n=start.node.childNodes[start.offset]
  return n instanceof Element&&n.matches('img[data-lmd-src]')?n:null
}
const same=(a:Element|null,b:Element|null)=>!!a&&a===b
export function resolveRichContext(options:Options):RichEditContext {
  const {pane,mode,target,docId,sourceRevision,epoch}=options
  const guards=options.guards??{},owner=targetOwner(pane,target)
  const base={mode,pane,docId,sourceRevision,epoch,guards,owner,range:null}
  // The editor Selection can remain in the pane while a native field owns
  // the event. In that case never report a usable editing selection.
  const selection=owner==='editor'?richSelection(pane,options.selection===undefined?pane.ownerDocument.getSelection():options.selection):null
  const fallback=editCapability(owner,guards,pane.isContentEditable)
  if(!selection)return {...base,kind:'unknown',ancestors:[],confidence:'unsupported',
    selection:{kind:'unknown',direction:'none'},capability:fallback==='editable'?'unknown':fallback,
    protectedSelection:'unknown',startKind:'unknown',endKind:'unknown',start:null,end:null,
    sameBlock:false,sameListItem:false,sameListParent:false,sameCode:false,sameCell:false}
  const image=exactImage(selection)
  const start=readRichEndpoint(pane,image??selection.start.node)
  const end=readRichEndpoint(pane,image??selection.end.node)
  const sameBlock=!!start&&!!end&&same(start.block,end.block)
  const sameScope=selection.collapsed||sameBlock&&!!start&&!!end&&same(start.owner,end.owner)
  const kind=sameScope&&start?.kind===end?.kind?start?.kind??'unknown':'unknown'
  const witness=!!start&&!!end&&(start.nonEditable||end.nonEditable||start.closedFoldBody||end.closedFoldBody||start.fence!==end.fence)
  // A cross-selection may include unseen folds or atomic blocks even with
  // ordinary endpoints. Keep the existing protection owners authoritative.
  const protectedSelection:ProtectedSelection=witness?'known':
    !start||!end||start.confidence!=='exact'||end.confidence!=='exact'||
    (!selection.collapsed&&selection.start.node!==selection.end.node&&!image)?'unknown':'clear'
  const confidence:Confidence=kind==='unknown'||!start||!end||start.confidence!=='exact'||end.confidence!=='exact'?'ambiguous':'exact'
  const capability=editCapability(owner,guards,pane.isContentEditable,
    witness||start?.projection==='syntaxMarker'||end?.projection==='syntaxMarker')
  return {...base,kind,ancestors:sameScope&&start?start.ancestors:[],confidence,selection,capability,
    protectedSelection,startKind:start?.kind??'unknown',endKind:end?.kind??'unknown',start,end,sameBlock,
    sameListItem:!!start&&!!end&&same(start.listItem,end.listItem),
    sameListParent:!!start&&!!end&&same(start.listParent,end.listParent),
    sameCode:!!start&&!!end&&same(start.code,end.code),sameCell:!!start&&!!end&&same(start.cell,end.cell)}
}

// A synchronous caller may reuse these raw endpoints while the same DOM and
// Selection still exist, before mutation. Do not cache this across events or
// use kind/confidence/capability to override the legacy clipboard guards.
export function nativeRangeEvidence(context:RichEditContext|undefined,pane:HTMLElement,mode:Exclude<EditMode,'sv'>,selection:Selection,range:Range){
  const snapshot=context?.selection,start=context?.start,end=context?.end
  if(!context||context.pane!==pane||context.mode!==mode||!pane.isConnected||snapshot?.kind!=='rich'||selection.rangeCount!==1||
    snapshot.anchor.node!==selection.anchorNode||snapshot.anchor.offset!==selection.anchorOffset||
    snapshot.focus.node!==selection.focusNode||snapshot.focus.offset!==selection.focusOffset||
    snapshot.start.node!==range.startContainer||snapshot.start.offset!==range.startOffset||
    snapshot.end.node!==range.endContainer||snapshot.end.offset!==range.endOffset||
    start?.node!==range.startContainer||end?.node!==range.endContainer||
    !pane.contains(start.node)||!pane.contains(end.node))return
  // exactImage() projects parent offsets onto IMG; the node checks above
  // intentionally decline that projection for the raw clipboard predicates.
  return {start:start.native,end:end.native}
}
