import {installTableWidths,type WidthAnchor} from './table-column-widths'
import {installBlockControls,type BlockControlsOwner} from './block-controls'
import {CurrentBlockModelCache} from './block-model'
import {installSelectionToolbar} from './selection-context-menu'
import {selectionIcon,type SelectionIcon} from './selection-icons'
import {proveReferenceGap,restoreReferenceGap,type ReferenceGap} from './reference-gap'
import {proveSelectionFoldProjection} from './selection-conversion'
import {proveBlockMoveProjection,proveParagraphGapProjection} from './block-gap-proof'
import {proveSelectionProjectionAlias,selectionAliasObserved,selectionAliasViewMarkdown,type SelectionProjectionAlias} from './selection-projection-alias'
import {previewListProjector,readListStyles,writeListStyles} from './nested-markers'
import {normalizeTaskHome} from './list-keyboard'
import {prepareRichFidelity,planPlainHardBreak,pendingIRInline,stripPendingInline,pendingFormatAttr} from './rich-inline-fidelity'
import {trimMarkSelection} from './mark-selection'
import {planSourceCrossInline,planRichCross} from './cross-block-format'
import { renderedImageReadPath,hasPastedImageScale,withPastedImageScale } from '../src/image-refs'
import {bindFenceClick,caretAtPoint,mixedFenceSelection,sourceFencePoint} from './fence-caret'
import {standaloneImageAttr} from './standalone-images'
import {bindStandaloneImageSelection} from './image-selection'
import {stripFoldView} from './fold-view'
import type {PictureFragment} from './clipboard-pictures'
import {blockPictureMarkdown,supportedBlockPictureRange,insertBlockPicturesAtRange,insertSeparatedSourcePictures,trailingPicturePath} from './clipboard-block-range'
import {planPartialPaste,pasteNotice,clearPasteNotice,nothingToPaste} from './clipboard-partial'
import {captureClipboard,clipboardHtmlText} from './clipboard-input'
import {insertImageBlocks,insertImageSource,landBelowTrailingImage} from './image-paste'
import { isSaveShortcut } from '../shared/saveShortcut'
import { writing, spreadsheet } from './writing'
import { planMarkdownListPaste } from './list-paste'
import {insertPastedWebsite} from './website-links'
import { planMarkdownParagraphPaste,wholePastePane } from './block-paste'
import {bindRenderedImageCopy} from './image-copy'
import {executeClipboardMutation} from './clipboard-command'
import {decisionConsumes,type CommandDecision} from './edit-command'
import { crossTocBoundary } from './toc-boundary'
import { planMergeBeforeSoftLines,executeParagraphJoin } from './paragraph-break'
import { planCodeClipboardHazard, planRichCodePaste, planImmediateCodePaste } from './code-paste'
import {resolveRichContext} from './edit-context-rich'
import {protectListQuote,markCopiedListQuote,retainCopiedListQuote} from './list-literal-quote'
import {serializeIrTasks} from './ir-task-spacing'
import {emptyTaskSourceAttr,projectEmptyTasks,serializeEmptyTasks,spinEmptyTasks,singleExplicitEmptyTask,trimEmptyTaskClipboard,captureEmptyTaskClear,nativeTaskIsCleared,type EmptyTaskClearWitness} from './empty-task-preservation'
import {serializeTablePipes} from './table-pipes'
import {rememberTables,restoreTableStyles,snapshotTableHistory,restoreTableHistory,type TableStyles} from './table-source'
import Vditor from 'vditor'
import { commitCodeLanguageDraft, grammarFor } from './code-languages'
import {planFenceLanguage} from './code-header-language'
import { editableCodeColors, tokenFragment } from './code-colors'
import DOMPurify from 'dompurify'
import { annotateContextPanel, fitSuggestion, installNativePopovers } from './native-popovers'
import {preserveSelectedImagePanel} from './context-anchor'
import { foldSpacing, foldTool, installFolds, restoreFoldSpacing } from './folds'
import { createPresentation } from './presentation'
import {hasPossibleHeadingId,previewHeadingIds} from './document-anchors'
import {changeHeadingLevels,sameHeadingDocument,type HeadingAction,type HeadingBaselineCache} from './heading-levels'
import {AstViewCache,createCommandAstRenderer,type AstSourceSnapshot} from './ast-view'
import {promoteVerifiedPlainMove} from './block-transaction'
import {adjustHeadingDom} from './heading-dom'
import {formattedHeadingExit,runFormattedHeadingExit,watchHeadingSplit} from './heading-split'
import type { Mode } from './Editor'
import {HistoryShadow} from './history-shadow'
import {captureSelectionWitness,proveSelectionProjection,restoreSelectionWitness,captureListSelectionWitness,restoreListSelectionWitness,verifyPlainParagraphSelection} from './history-selection'
import type {HistoryPlan,HistorySelection} from './edit-history'
import type {NativeHistoryDirection,NativeHistoryReceipt,NativeHistoryState} from './native-history'

type HistoryAuthority=Readonly<{domain:string;seq:number;editable:boolean;requestFloor:number}>
type HistoryReplayReceipt=HistoryAuthority & {type:'historyReceipt';requestId:number;accepted:boolean;text:string;reason?:string}
type HostSourceCommand=Readonly<{domain:string;seq:number;before:string;next:string}>
type State = { outlineDuringRoutineCheck?:boolean; mode: Mode; readOnly: boolean; allowMarkdownConversion?: boolean; value?: string;history?:HistoryAuthority;toc?:HostSourceCommand;imageReference?:HostSourceCommand }
type Reply = string | Blob
type LuteMethods = Record<string, (html: string, ...args: unknown[]) => string> & {SetHeadingID(enabled:boolean):void}
const bridge = window as Window & typeof globalThis & {
  localSnapshotTableHistory?: (live:HTMLElement,clone:HTMLElement)=>void
  localRestoreTableHistory?: (pane:HTMLElement)=>void
  localTableReplacement?: (old:Element,replacement:Element)=>void
  localFitSuggestion?: typeof fitSuggestion
  localSettleWysToolbar?: (owner:Vditor['vditor'],allowMissing:boolean,discardOnly?:boolean)=>void
  localSettleIRToolbar?: (owner:Vditor['vditor'],allowMissing:boolean,discardOnly?:boolean)=>void
  localContextPanel?: typeof annotateContextPanel
  localPreserveSelectedImagePanel?: typeof preserveSelectedImagePanel
  localLute?: (lute: LuteMethods) => LuteMethods
  localTrimTaskClipboard?: typeof trimEmptyTaskClipboard
  localTaskProjectionUnsafe?: ()=>boolean
  localDiagram?: (root: HTMLElement) => void
  localHighlight?: (root: HTMLElement | Document) => void
  localMath?: (root: HTMLElement | Document) => void
  katex?: {
    renderToString: (source: string, config: {
      output: 'mathml'; trust: false; displayMode: boolean; throwOnError: true;
      strict: 'error'; maxSize: number; maxExpand: number;
    }) => string
  }
  hljs?: { getLanguage: (language: string) => unknown; highlight: (source: string, options: { language: string; ignoreIllegals: boolean }) => { value: string } }
}
const guard = document.getElementById('guard')!
const root = document.getElementById('editor')!
bridge.localSnapshotTableHistory=(live,clone)=>snapshotTableHistory(tableLayout,live,clone)
bridge.localRestoreTableHistory=pane=>restoreTableHistory(tableLayout,pane)
bridge.localTableReplacement=(old,replacement)=>{
  const original=tableLayout?.byNode.get(old)
  if(original)tableLayout!.byNode.set(replacement,original)
}
bridge.localFitSuggestion = fitSuggestion
bridge.localContextPanel = annotateContextPanel
bridge.localPreserveSelectedImagePanel = preserveSelectedImagePanel
const nativePopovers = installNativePopovers(root,e=>Boolean(editor?.vditor.hint.select(e,editor.vditor)),runHeadingAction,()=>Boolean(editor&&blockEditable()))
let channel: MessagePort
let contextWatch=0,contextSampleTimer:number|undefined
let contextPointer:{x:number;y:number;buttons:number;time:number}|undefined
function sampleContextPointer(event:PointerEvent){
  if(event.pointerType!=='mouse'||!event.isTrusted)return
  contextPointer={x:event.clientX,y:event.clientY,buttons:event.buttons,time:performance.timeOrigin+event.timeStamp}
  if(contextSampleTimer!==undefined)return
  // Trailing sample ensures that a quick final move into the iframe is
  // observed, without sending every pointer event across browsing contexts.
  contextSampleTimer=window.setTimeout(()=>{
    contextSampleTimer=undefined
    if(contextWatch&&contextPointer)channel.postMessage({type:'contextPointer',id:contextWatch,...contextPointer})
    contextPointer=undefined
  },32)
}
function watchContextPointer(id:number){
  if(!Number.isSafeInteger(id)||id<0||id===contextWatch)return
  window.clearTimeout(contextSampleTimer);contextSampleTimer=undefined;contextPointer=undefined
  if(!contextWatch&&id)document.addEventListener('pointermove',sampleContextPointer,{capture:true,passive:true})
  if(contextWatch&&!id)document.removeEventListener('pointermove',sampleContextPointer,true)
  contextWatch=id
}
let editor: Vditor | undefined
let source = ''
let sourceRevision=0
const historyShadow=new HistoryShadow(restoreNativeListCaret,restoreNativeWholeMove)
let listTabIntent:{owner:object;token:object;epoch:number;mode:Mode;outdent:boolean}|undefined
let historyAuthority:HistoryAuthority|undefined
let outlineDuringRoutineCheck=false
let historyRequestId=0
let allowMarkdownConversion=false
let historyReplay:{plan:HistoryPlan;requestId:number;epoch:number;mode:Mode;domain:string;prior:string;timer:number;syncing?:boolean}|undefined
const commandAstCache=new AstViewCache()
const currentBlockModels=new CurrentBlockModelCache()
const commandAstSnapshot=():AstSourceSnapshot=>Object.freeze({docId:'editor-iframe',
  sourceRevision,source,dialect:'vditor4-lute1.7.6/'+mode+'/'+epoch,dirty:false})
// The iframe is scoped to one document. Never eagerly parse an ordinary input.
function adoptSource(next:string){
  if(next===source)return
  source=next;sourceRevision++;commandAstCache.invalidate();currentBlockModels.invalidate();blockControls.reset()
}
let reading = false
// Keep the live editor, its source, selection and undo stack. Use the same
// sanitized offline preview as split view, rather than remounting Vditor.
function syncReader(){
  if(!editor || loading)return
  const v=editor.vditor, preview=v.preview
  if(!preview)return
  if(reading){
    preview.element.style.display='block'
    // WYSIWYG/IR reading also uses Vditor's delayed preview renderer. A
    // cross-document anchor must await that same parse callback.
    waitingForPreview=true
    preview.render(v)
  }
  else if(mode!=='sv')preview.element.style.display='none'
}
let mode: Mode = 'wysiwyg'
const outlineDocument=Object.freeze({})
const presentation=createPresentation(root,()=>mode,data=>channel?.postMessage(data),text=>editor?.vditor.lute.RenderJSON(text),()=>({
  document:outlineDocument,epoch,revision:sourceRevision,dialect:'vditor4-lute1.7.6/'+mode+'/'+allowMarkdownConversion,
  authority:historyAuthority?.domain,eligible:!!editor&&mode!=='sv'&&!reading&&!loading&&!composing&&!blocked&&!readOnly&&(historyAuthority?.editable===true||outlineDuringRoutineCheck)
}),{
  available:()=>mode!=='sv'&&!navigationHold&&historyEditable()&&historyAuthority?.editable===true,
  change:(owner,from,to)=>{
    if(!editor||mode==='sv'||navigationHold||!historyEditable()||historyAuthority?.editable!==true)return false
    const current=editor,v=current.vditor,pane=v[mode]!.element
    const apply=planFenceLanguage(owner,pane,mode==='ir',from,to)
    if(!apply)return false
    captureHistory(pane)
    const undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean}
    if(undo.takePending?.(mode))undo.addToUndoStack(v)
    apply();bridge.localHighlight?.(owner)
    ;(current as Vditor & {localCommitHeadingChange():void}).localCommitHeadingChange()
    undo.addToUndoStack(v);flush()
    return true
  },
})
const folds=installFolds(root,()=>mode,{
  hint:message=>editor?.tip(message,3200),
  enabled:()=>!!editor&&mode!=='sv'&&!readOnly&&!reading&&!blocked&&!loading&&!composing,
  syncCaret:(pane,range)=>{
    // Vditor remembers the range on blur, before an external disclosure click.
    // Refresh that native fallback as well as the live DOM selection.
    if(!editor||mode==='sv')return
    const current=editor.vditor[mode]
    if(current?.element===pane)current.range=range.cloneRange()
  },
  commit:mutate=>{
    if(!editor)return
    const current=editor,v=current.vditor
    const undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean}
    if(undo?.takePending?.(mode))undo.addToUndoStack(v)
    mutate()
    ;(current as Vditor & {localCommitHeadingChange():void}).localCommitHeadingChange()
    undo?.addToUndoStack(v);flush()
  },
})

root.addEventListener('keyup',e=>{
  if(e.key!=='Home'||e.isComposing||e.keyCode===229||e.ctrlKey||e.altKey||e.metaKey||
    !editor||mode==='sv'||readOnly||reading||blocked||loading||composing)return
  const pane=editor.vditor[mode]?.element
  if(pane&&e.target instanceof Node&&pane.contains(e.target))normalizeTaskHome(pane,e.shiftKey)
},true)
let blocked = false
// The initial conversion warning has never enabled native edits. Only an
// exact-source gallery proposal can pass this *read-only* checkpoint; the
// warning and all normal editor protections remain in force.
let openingConversionGuard:{epoch:number;revision:number}|undefined
// Reset at each mount; a failed real task witness must never authorize a
// normalized value to enter the host draft/original persistence pipeline.
let emptyTaskProofFailed=false,emptyTaskSerializationUnsafe=false
let openingConversion: { original: string; normalized: string } | undefined
let openingReferenceGap:{proof:ReferenceGap;node?:HTMLElement}|undefined,referenceGapFailed=false
let headingBaseline: {rev:string;text:string} | undefined
const headingBaselineCache:HeadingBaselineCache={}
let headingActionsShown=true,headingActionsBusy=false
// Exact source aliases are needed only when rich serialization changes the
// spelling of the heading or already accepted source formatting. They follow
// the current undo stack and never outlive an editor mount. Refuse another
// ambiguous action rather than evict an alias that undo may still require.
const headingAliases=new Map<string,string>()
let readOnly = true
// A hold is acquired only after the old editor has published its last
// change, over the same ordered port as the checkpoint ACK. It is distinct
// from host permissions so a failed navigation cannot unlock a read-only doc.
let hostReadOnly=true
let navigationHold:{token:string;domain:string}|undefined
let composing = false
// Unlike the deferred flush lock, this tracks the live browser candidate.
let compositionTarget:EventTarget|null = null
let compositionEpoch = 0
let loading = false
let epoch = 0
let anchorJumpEpoch = -1
let waitingForPreview = false
let pendingPreviewAnchor: Parameters<ReturnType<typeof writing>>[0] | undefined
let pendingEditorJump: Parameters<ReturnType<typeof writing>>[0] | undefined
let serial = 0
let foldLayout:ReturnType<typeof foldSpacing>=[]
let tableLayout:TableStyles|undefined
// Native patch identities, not source text or ordinals, own rich formatting
// maps across a reorder. One shared pair per layout, GC with Vditor's stack.
type RichLayout={tables:typeof tableLayout;folds:typeof foldLayout}
const blockHistoryLayouts=new WeakMap<object,RichLayout>()
const layoutPair=():RichLayout=>({tables:tableLayout,folds:foldLayout})
function useLayout(l:RichLayout){tableLayout=l.tables;foldLayout=l.folds}
let ambiguousTableEdit=false
let latestState: State | undefined
const pending = new Map<number, {resolve:(value: Reply) => void; reject:(error:Error) => void}>()
type ResourceEntry = { promise: Promise<string>; url?: string; copyId?:number }
const copyImages=new Map<string,number>()
let imageCopyEnabled=false
const urls = new Map<string, ResourceEntry>()
const maxCachedResources = 64
let cleanupTimer: number | undefined

function cleanupResources() {
  if (urls.size <= maxCachedResources) return
  // Chromium can still resolve a detached image during a Vditor remount.
  // Wait for a quiet interval and keep all resources used by the current DOM.
  clearTimeout(cleanupTimer)
  cleanupTimer = window.setTimeout(() => {
    cleanupTimer = undefined
    const visible = new Set(Array.from(root.querySelectorAll<HTMLImageElement>('img[src^="blob:"]'), img => img.src))
    for (const [key, entry] of urls) {
      if (urls.size <= maxCachedResources) break
      if (!entry.url || visible.has(entry.url)) continue
      urls.delete(key)
      if(copyImages.delete(entry.url))channel.postMessage({type:'releaseCopyImage',id:entry.copyId})
      URL.revokeObjectURL(entry.url)
    }
  }, 750)
}
const report = (e: unknown) => channel.postMessage({type:'error', message: e instanceof Error ? e.message : String(e)})
function request(kind: 'image' | 'diagram' | 'upload', input: string | File, issued?:(id:number)=>void): Promise<Reply> {
  const id = ++serial
  issued?.(id)
  channel.postMessage({type:'resource', id, kind, input})
  return new Promise((resolve, reject) => {
    pending.set(id, {resolve, reject})
    setTimeout(() => {
      if (pending.delete(id)) reject(Object.assign(new Error('资源请求超时'),{skipImage:kind==='upload'}))
    }, 45000)
  })
}
function resource(kind: 'image' | 'diagram', input: string) {
  const key = kind + ':' + input
  const existing = urls.get(key)
  if (existing) {
    urls.delete(key)
    urls.set(key, existing)
    return existing.promise
  }
  let id=0
  const entry: ResourceEntry = {
    promise: request(kind, input,n=>{id=n}).then(blob => {
      if (!(blob instanceof Blob) || !/^image\/(png|gif|jpeg|webp)$/i.test(blob.type)) throw new Error('图像格式无效')
      entry.url = URL.createObjectURL(blob)
      if(kind==='image'){entry.copyId=id;copyImages.set(entry.url,id)}
      cleanupResources()
      return entry.url
    }),
  }
  urls.set(key, entry)
  entry.promise.catch(() => { if (urls.get(key) === entry) urls.delete(key) })
  return entry.promise
}

// Keep original image references in an inert attribute while the sandbox displays blob URLs.
function restore(markup:string,normalizeImageBlank=false,imageHeading?:(h:Element)=>void) {
  if (!markup.includes('data-lmd-src') && !markup.includes('data-localmd-code-view') && !markup.includes('data-localmd-language') &&
      !markup.includes('data-localmd-math-source') && !markup.includes('data-lmd-fold') && !markup.includes(standaloneImageAttr)) return markup
  const t = document.createElement('template')
  t.innerHTML = markup
  if(normalizeImageBlank){
    // Chrome adds a sole BR to a blank editing paragraph as a caret
    // placeholder. Around an atomic image, serializing that BR as real
    // content adds a second unwanted LF; undoing the picture then appears
    // to move the blank line. Normalize only the detached Markdown copy.
    const imageBlock='p['+standaloneImageAttr+']'
    for(const br of t.content.querySelectorAll('p[data-block="0"] > br:only-child')){
      const p=br.parentElement!
      if(p.childNodes.length===1&&(p.previousElementSibling?.matches(imageBlock)||p.nextElementSibling?.matches(imageBlock)))br.remove()
    }
  }
  for(const el of t.content.querySelectorAll('['+standaloneImageAttr+']'))el.removeAttribute(standaloneImageAttr)
  stripFoldView(t.content)
  for (const img of t.content.querySelectorAll('img[data-lmd-src]')) {
    img.setAttribute('src', img.getAttribute('data-lmd-src')!)
    img.removeAttribute('data-lmd-src')
    img.removeAttribute('data-lmd-paste-scale')
    if(img.hasAttribute('data-lmd-image-error')){
      img.removeAttribute('data-lmd-image-error')
      img.removeAttribute('aria-description')
    }
    if(imageHeading){
      const h=img.closest('h1,h2,h3,h4,h5,h6')
      if(h&&!h.textContent?.replace(/\u200b/g,'').trim())imageHeading(h)
    }
  }
  for (const code of t.content.querySelectorAll('code[data-localmd-code-view]')) {
    code.textContent = code.textContent
    code.classList.remove('hljs')
    code.removeAttribute('data-localmd-code-view')
  }
  for(const code of t.content.querySelectorAll('code[data-localmd-language]'))code.removeAttribute('data-localmd-language')
  for (const math of t.content.querySelectorAll('[data-localmd-math-source]')) {
    math.textContent = math.getAttribute('data-localmd-math-source')
    math.removeAttribute('data-localmd-math-source')
    math.removeAttribute('data-math')
  }
  return t.innerHTML
}
// Lute drops an image-only WYS heading as if it were textually empty.
// Protect only that detached serialization copy, never the live DOM or MD.
function convertWys(markup:string,serialize:(s:string)=>string,normalizeBlank=false) {
  let witness=''
  const prepared=restore(writeListStyles(markup,false),normalizeBlank,h=>{
    if(!witness)do{witness='LMDIMAGEHEADING'+crypto.randomUUID().replaceAll('-','')}while(markup.includes(witness))
    h.append(witness)
  })
  const value=serializeTablePipes(prepareRichFidelity(prepared,true),serialize,false)
  return witness?value.replaceAll(witness,''):value
}
DOMPurify.addHook('afterSanitizeAttributes', node => {
  if (node.nodeName === 'IMG') {
    const src = node.getAttribute('src')
    node.removeAttribute('src')
    node.removeAttribute('data-lmd-src')
    if (src) {
      node.setAttribute('data-lmd-src', src)
      node.toggleAttribute('data-lmd-paste-scale',hasPastedImageScale(src))
    }
  }
  if (node.nodeName === 'INPUT') {
    node.setAttribute('type', 'checkbox')
    node.removeAttribute('name')
  }
})
function clean(markup: string) {
  const safe = DOMPurify.sanitize(readListStyles(markup), {
    ALLOWED_TAGS: ['a','p','div','span','h1','h2','h3','h4','h5','h6','ul','ol','li','hr','br','wbr',
      'img','table','thead','tbody','tfoot','tr','th','td','strong','em','b','i','del','s','mark','sub',
      'sup','ins','pre','code','blockquote','input','section','kbd','small','u','abbr','details','summary'],
    ALLOWED_ATTR: ['class','src','alt','href','title','align','type','checked','start','colspan','rowspan','disabled','open'],
    ALLOW_DATA_ATTR: true, ALLOW_ARIA_ATTR: false, ADD_URI_SAFE_ATTR: ['src'],
    FORBID_ATTR: [emptyTaskSourceAttr,standaloneImageAttr,'data-lmd-image-error','data-lmd-paste-scale','style','form','srcset','target','id','name','contenteditable','autofocus','data-localmd-code-view','data-localmd-language','data-localmd-math-source','data-lmd-fold','data-lmd-fold-token','data-lmd-fold-body','data-lmd-fold-view-id','data-lmd-has-folds','data-lmd-heading-id','data-lmd-toc-marker'],
  })
  if (!safe.includes('data-type="html-')) return safe
  const t = document.createElement('template')
  t.innerHTML = safe
  for (const item of t.content.querySelectorAll('[data-type="html-block"],[data-type="html-inline"]')) {
    const preview = item.querySelector('.vditor-ir__preview,.vditor-wysiwyg__preview')
    if (!preview) continue
    const literal = item.querySelector('code')?.textContent ?? ''
    if (item.matches('[data-type="html-block"]') && preview.classList.contains('vditor-wysiwyg__preview')) {
      // Vditor's source toggle reads firstElementChild.classList. Keep an inert
      // child even for empty markup; never parse the raw Markdown HTML.
      const text = document.createElement('span')
      text.textContent = literal
      preview.replaceChildren(text)
      // Generated TOC delimiters remain the original inert HTML source.
      // CSS hides only a matched pair on either side of a generated link
      // list, not regular HTML or marker-looking examples in code.
      const toc=/^<!-- localmd:toc:(start|end) -->(?:\n)?$/.exec(literal)
      if(toc)item.setAttribute('data-lmd-toc-marker',toc[1])
    } else preview.textContent = literal
  }
  return t.innerHTML
}
bridge.localTrimTaskClipboard=(value,markup)=>emptyTaskSerializationUnsafe?value.trim():trimEmptyTaskClipboard(value,markup)
bridge.localTaskProjectionUnsafe=()=>emptyTaskProofFailed
bridge.localLute = lute => {
  // Retain authored heading IDs across open/save in the WYSIWYG DOM. DOM
  // id/name still go through the existing sanitizer unchanged.
  lute.SetHeadingID(true)
  const normalize = (name: string, pre: (s: string) => string, post: (s: string) => string) => {
    const original = lute[name].bind(lute)
    lute[name] = (s: string, ...args: unknown[]) => post(original(pre(s), ...args))
  }
  const previewListStyles=previewListProjector(lute.Md2VditorDOM.bind(lute))
  for (const [fn,kind] of [['Md2VditorDOM','wysiwyg'],['Md2VditorIRDOM','ir']] as const){
    const raw=lute[fn].bind(lute)
    lute[fn]=(s:string,...args:unknown[])=>{
      const projected=projectEmptyTasks(s,m=>raw(m,...args),clean,kind)
      if(projected.unsafe)emptyTaskProofFailed=true
      return projected.value
    }
  }
  const mdToHtml=lute.Md2HTML.bind(lute)
  lute.Md2HTML=(s:string,...args:unknown[])=>{
    const html=projectEmptyTasks(s,m=>mdToHtml(m,...args),clean,'html').value
    const safe=previewListStyles(html,s)
    return hasPossibleHeadingId(s)?previewHeadingIds(safe,lute.RenderJSON(s)):safe
  }
  for (const fn of ['HTML2VditorDOM','HTML2VditorIRDOM']) normalize(fn, restore, clean)
  // IR re-parses the current table on ordinary input, using the same GFM
  // rule as VditorIRDOM2Md. Apply the structural escape to that copy too.
  const keepSpin=(s:string,spin:(value:string)=>string)=>{
    const result=spinEmptyTasks(s,spin,m=>clean(restore(m)))
    if(result.unsafe)emptyTaskProofFailed=true
    return result.value
  }
  const keepSerialized=(s:string,serialize:(value:string)=>string)=>{
    const result=serializeEmptyTasks(s,serialize)
    emptyTaskSerializationUnsafe=result.unsafe
    return result.value
  }
  const irSpin=lute.SpinVditorIRDOM.bind(lute)
  lute.SpinVditorIRDOM=(s:string,...args:unknown[])=>keepSpin(s,m=>clean(serializeTablePipes(prepareRichFidelity(restore(writeListStyles(m,true)),false),h=>irSpin(h,...args),true)))
  const wysSpin=lute.SpinVditorDOM.bind(lute),wysToMd=lute.VditorDOM2Md.bind(lute)
  lute.SpinVditorDOM=(s:string,...args:unknown[])=>keepSpin(s,m=>clean(convertWys(m,h=>wysSpin(h,...args))))
  lute.VditorDOM2Md=(s:string,...args:unknown[])=>keepSerialized(s,m=>convertWys(m,h=>wysToMd(h,...args),true))
  const irToMd=lute.VditorIRDOM2Md.bind(lute)
  lute.VditorIRDOM2Md=(s:string,...args:unknown[])=>keepSerialized(s,m=>serializeIrTasks(prepareRichFidelity(stripPendingInline(restore(writeListStyles(m,true))),false),h=>serializeTablePipes(h,j=>irToMd(j,...args),true)))
  return lute
}

const renderedCode = new WeakMap<HTMLElement, { source:string; grammar:string }>()
const previewContainers = '.vditor-preview,.vditor-ir__preview,.vditor-wysiwyg__preview'
const skippedLanguages = new Set(['abc','echarts','flowchart','graphviz','markmap','math','mermaid','mindmap','plantuml','puml','smiles','wavedrom'])
const refreshCodeColors=editableCodeColors(root,()=>bridge.hljs,tag=>skippedLanguages.has(tag))
bridge.localHighlight = pane => {
  refreshCodeColors()
  const hl=bridge.hljs;if(!hl)return
  for (const code of pane.querySelectorAll<HTMLElement>('pre > code')) {
    if (!code.closest(previewContainers)) continue
    const tag=[...code.classList].find(c=>c.startsWith('language-'))?.slice(9).toLowerCase()??''
    // Share only the generated badge with the paired rich-edit source. Never put
    // syntax markup or a second copy of the text in the live editable node.
    const pre=code.parentElement
    const live=pre?.matches('.vditor-wysiwyg__preview,.vditor-ir__preview') && pre.parentElement?.matches('[data-type=code-block]')
      ? pre.parentElement.querySelector<HTMLElement>(':scope > :is(.vditor-wysiwyg__pre,.vditor-ir__marker--pre) > code') : null
    const syncBadge=(badge?:string)=>{
      if(!live||live.dataset.localmdLanguage===badge)return
      if(badge)live.dataset.localmdLanguage=badge
      else delete live.dataset.localmdLanguage
    }
    // Never tokenize (or reset a sibling renderer's) math, diagrams or embeds.
    if(skippedLanguages.has(tag)||tag==='chart'||tag==='media'){syncBadge();code.removeAttribute('data-localmd-language');continue}
    // Reserve the same header in preview and source, including plain text,
    // empty code and tags without an installed grammar. The badge is decoration.
    const badge=tag||'纯文本'
    if(code.dataset.localmdLanguage!==badge)code.dataset.localmdLanguage=badge
    syncBadge(badge)
    const source=code.textContent||'',grammar=grammarFor(tag),unpaint=()=>{
      if(code.hasAttribute('data-localmd-code-view')){
        code.replaceChildren(document.createTextNode(source));code.classList.remove('hljs')
        code.removeAttribute('data-localmd-code-view')
      }
      renderedCode.delete(code)
    }
    if(!source || source.length>65536 || !/^[a-z0-9_+#.-]{1,32}$/.test(tag) || !hl.getLanguage(grammar) || grammar==='plaintext'){unpaint();continue}
    const prior=renderedCode.get(code)
    if(prior?.source===source && prior.grammar===grammar && code.dataset.localmdLanguage===tag){syncBadge(tag);continue}
    try {
      const fragment=tokenFragment(source,grammar,hl)
      if(!fragment){unpaint();continue}
      code.replaceChildren(fragment);code.dataset.localmdCodeView='1';code.dataset.localmdLanguage=tag;code.classList.add('hljs')
      syncBadge(tag);renderedCode.set(code,{source,grammar})
    } catch {unpaint()}
  }
}

const renderedMath = new WeakSet<HTMLElement>()
bridge.localMath = pane => {
  if (!bridge.katex) return
  for (const math of pane.querySelectorAll<HTMLElement>('.language-math')) {
    if (!math.closest(previewContainers) || renderedMath.has(math) ||
        math.closest('.vditor-wysiwyg__pre,.vditor-ir__marker--pre')) continue
    const original = math.textContent || ''
    const source = original.replaceAll('\u00a0',' ').trim()
    if (!source || source.length > 4096) continue
    renderedMath.add(math)
    try {
      const markup = bridge.katex.renderToString(source, {
        output:'mathml', trust:false, displayMode:math.tagName === 'DIV', throwOnError:true,
        strict:'error', maxSize:20, maxExpand:250,
      })
      const inert = document.createElement('template')
      inert.innerHTML = markup
      // KaTeX's annotation contains the raw source. Drop it with its text
      // before sanitizing so it cannot be duplicated as visible math content.
      for (const annotation of inert.content.querySelectorAll('annotation,annotation-xml')) annotation.remove()
      const fragment = DOMPurify.sanitize(inert.innerHTML, {USE_PROFILES:{mathMl:true},
        FORBID_TAGS:['annotation','annotation-xml','a','mglyph','img'],
        FORBID_ATTR:['href','xlink:href','src','style','id','name','actiontype'],
        ALLOW_DATA_ATTR:false, ALLOW_ARIA_ATTR:false, RETURN_DOM_FRAGMENT:true})
      if (fragment?.querySelector('math')?.namespaceURI !== 'http://www.w3.org/1998/Math/MathML') continue
      // Vditor expects data-math for its own copy/preview logic. The second
      // marker lets the Lute adapter remove visual MathML when serializing.
      math.setAttribute('data-math', original)
      math.setAttribute('data-localmd-math-source', original)
      math.replaceChildren(fragment)
    } catch {
      math.title = '该公式不能离线排版，已保留源码'
    }
  }
}

// Image title is authored Markdown, not a resource status. Keep the loading
// error on the live presentation only; do not let a later ordinary edit adopt it.
function imageLoadIssue(img:HTMLImageElement,message?:string) {
  if(message){
    img.dataset.lmdImageError=message
    img.setAttribute('aria-description',message)
  }else{
    img.removeAttribute('data-lmd-image-error')
    img.removeAttribute('aria-description')
  }
}
const resolving = new WeakMap<HTMLImageElement, string>()
function populateImages() {
  for (const img of root.querySelectorAll<HTMLImageElement>('img[data-lmd-src]')) {
    const path = img.dataset.lmdSrc!
    img.toggleAttribute('data-lmd-paste-scale',hasPastedImageScale(path))
    if (resolving.get(img) === path) continue
    resolving.set(img, path)
    imageLoadIssue(img)
    if (/^(?!localmd-asset:)(?:[a-z][\w+.-]*:|[\\/])/i.test(path.trim())) {
      imageLoadIssue(img,'已阻止远程或绝对路径图片')
      continue
    }
    resource('image', renderedImageReadPath(path)).then(url => {
      if (img.isConnected && img.dataset.lmdSrc === path) img.src = url
    }).catch(e => { if(img.isConnected&&img.dataset.lmdSrc===path)imageLoadIssue(img,String(e.message||'图片加载失败')) })
  }
}
new MutationObserver(() => {
  populateImages()
  cleanupResources()
}).observe(root, {subtree:true, childList:true, attributes:true, attributeFilter:['data-lmd-src']})

bridge.localDiagram = pane => {
  for (const block of pane.querySelectorAll<HTMLElement>('.language-plantuml,.language-puml')) {
    if (block.closest('.vditor-wysiwyg__pre,.vditor-ir__marker--pre')) continue
    const text = block.textContent?.trim()
    if (!text) continue
    setTimeout(async () => {
      if (!block.isConnected || block.textContent?.trim() !== text) return
      try {
        const url = await resource('diagram', text)
        if (!block.isConnected || block.textContent?.trim() !== text) return
        const image = new Image()
        image.alt = 'PlantUML 图表'
        image.src = url
        block.replaceChildren(image)
      } catch (e) {
        if (block.textContent?.trim() !== text) return
        const error = document.createElement('small')
        error.className = 'diagram-error'
        error.textContent = '图表未渲染 · ' + (e instanceof Error ? e.message : '未知错误')
        block.append(error)
      }
    }, 500)
  }
}

function widthAuthority(){
  return historyEditable()&&!navigationHold&&historyAuthority?.editable
    ?{domain:historyAuthority.domain,seq:historyAuthority.seq,revision:sourceRevision}:undefined
}
function widthAnchor(state:NativeHistoryState):WidthAnchor|undefined{
  if(!historyAuthority)return
  const s=historyShadow.state()
  return {domain:historyAuthority.domain,epoch,native:state.current,
    stateId:s&&s.domain===historyAuthority.domain&&s.source===source&&s.sourceRevision===sourceRevision&&!historyShadow.hasPendingPush()&&!historyShadow.awaitingApply()?s.stateId:undefined}
}
function settleWidthAnchor(){
  if(!editor||!widthAuthority())return
  const v=editor.vditor,undo=v.undo as typeof v.undo & {localHistoryState:(m:Mode)=>NativeHistoryState;takePending:(m:Mode)=>boolean;addToUndoStack:(owner:typeof v,origin?:'pending')=>void}
  // This boundary runs only on a width command or history action, never
  // on pointermove, normal keystrokes, or toolbar availability checks.
  if(undo.takePending(mode)){flush();undo.addToUndoStack(v,'pending')}
  else if(historyShadow.hasPendingPush()||historyShadow.awaitingApply())flush()
  return widthAuthority()?widthAnchor(undo.localHistoryState(mode)):undefined
}
const tableColumns=installTableWidths(root,widthAuthority,data=>channel.postMessage(data),{
  checkpoint:settleWidthAnchor,
  changed(branch){
    if(branch){
      historyShadow.ledger.discardRedo()
      if(editor){const u=editor.vditor.undo as typeof editor.vditor.undo & {localDiscardRedo:(m:Mode)=>void};u.localDiscardRedo(mode)}
    }
    refreshHistory()
  },
  dispatch(direction){if(editor&&widthAuthority())editor.vditor.undo?.[direction](editor.vditor)}
})
function tableNodes(){return mode==='sv'||!editor?[]:Array.from(editor.vditor[mode]!.element.querySelectorAll('table'))}
function restoreFormatting(serialized:string){
  const result=tableLayout?.records.length?restoreTableStyles(serialized,tableLayout,tableNodes()):{text:serialized,ambiguous:false}
  ambiguousTableEdit=result.ambiguous
  // Lute appends a terminal LF; preserve the file's original ending.
  return result.text.replace(/\n+$/, '')+(source.match(/\n+$/)?.[0]??'')
}
function preserveFold(serialized:string){
  const normalized=restoreFormatting(serialized)
  const preserved=restoreFoldSpacing(normalized,foldLayout)
  return editor&&preserved!==normalized&&editor.vditor.lute.Md2HTML(preserved)===editor.vditor.lute.Md2HTML(normalized)?preserved:normalized
}
function liveReferenceGap(){
  const gap=openingReferenceGap,pane=mode==='wysiwyg'&&editor?.vditor.wysiwyg?.element
  if(!gap||!pane)return false
  const match=(n:Element)=>n instanceof HTMLElement&&n.parentElement===pane&&n.dataset.type==='link-ref-defs-block'&&n.textContent?.replace(/\n+$/,'')===gap.proof.line
  if(gap.node&&match(gap.node))return true
  const nodes=Array.from(pane.querySelectorAll<HTMLElement>(':scope > [data-type="link-ref-defs-block"]')).filter(match)
  gap.node=nodes.length===1?nodes[0]:undefined
  return !!gap.node
}
function text(serialized?: string){
  if(!editor)return source
  if(mode==='sv')return editor.vditor.sv!.element.value
  const value=preserveFold(serialized ?? editor.getValue())
  // A mount-time source/AST witness plus the actual unchanged rich
  // definition preserves its author-written separator on subsequent edits.
  // No parse, new projection or global gap rewrite during ordinary input.
  if(openingReferenceGap){
    const restored=liveReferenceGap()?restoreReferenceGap(openingReferenceGap.proof,source,value):undefined
    referenceGapFailed=restored===undefined
    return restored??value
  }
  return value
}
function historySource(){return {source,sourceRevision,mode,epoch}}
function historySelection(){
  const pane=editor?.vditor[mode]?.element
  // A host mode-switch click blurs the frame without invalidating its actual
  // selection. A focused native field, by contrast, owns a different caret.
  const active=document.activeElement
  return pane&&(active===pane||!document.hasFocus()&&(active===pane||active===document.body))?
    captureSelectionWitness(mode,pane,source,false,allowMarkdownConversion):{kind:'unknown' as const,mode}
}
function historyEditable(){
  return !!editor&&!readOnly&&!blocked&&!reading&&!loading&&!composing&&!historyReplay
}
function refreshHistory(){
  if(!editor)return
  const v=editor.vditor,undo=v.undo as typeof v.undo & {localHistoryRefresh?:(owner:typeof v)=>void}
  undo?.localHistoryRefresh?.(editor.vditor)
}
function historyFlush(){
  const before=historyShadow.state()
  historyShadow.flush(historySource(),historySelection)
  if(historyShadow.state()!==before)refreshHistory()
}
function captureHistory(target:EventTarget|null){
  if(!historyAuthority||!historyEditable()||target!==editor?.vditor[mode]?.element)return
  // A second native action may cancel the previous delayed callback. Reuse
  // the existing flush only at that boundary, never on normal typing.
  if(historyShadow.awaitingApply()||historyShadow.hasPendingListTab())flush()
  historyShadow.captureBefore(historySource(),historySelection)
}
function restoreNativeListCaret(selection:HistorySelection,observed:ReturnType<typeof historySource>){
  if(!historyEditable()||mode==='sv'||observed.epoch!==epoch||observed.mode!==mode||observed.source!==source||observed.sourceRevision!==sourceRevision||selection.kind!=='source')return
  const pane=editor?.vditor[mode]?.element,s=document.getSelection()
  // Old native rich list undo can put the caret at the editor root end
  // rather than its label. Leave every normally restored native caret
  // alone; only the matched, already committed Tab entry may repair this
  // exact bad projection using its original proved source selection.
  if(!pane||!document.hasFocus()||document.activeElement!==pane||!s||!s.isCollapsed||s.anchorNode!==pane||s.focusNode!==pane||
     s.anchorOffset!==pane.childNodes.length||s.focusOffset!==pane.childNodes.length)return
  try{restoreListSelectionWitness(mode,pane,source,selection)}catch{/* never change source or history on a failed caret proof */}
}
function restoreNativeWholeMove(selection:HistorySelection,observed:ReturnType<typeof historySource>){
  if(!historyEditable()||mode==='sv'||observed.epoch!==epoch||observed.mode!==mode||observed.source!==source||observed.sourceRevision!==sourceRevision||selection.kind!=='source')return
  const pane=editor?.vditor[mode]?.element
  if(!pane||!document.hasFocus()||document.activeElement!==pane)return
  // The exact known group move or matching history step owns this repair.
  // No source, history entry or permission changes are permitted here.
  try{verifyPlainParagraphSelection(pane,source,selection,true)}catch{}
}
function listTabBefore(owner:object,outdent:boolean):object|undefined{
  if(!historyAuthority||!historyEditable()||editor?.vditor!==owner||mode==='sv')return
  const pane=editor.vditor[mode]!.element,v=editor.vditor
  const first=captureListSelectionWitness(mode,pane,source)
  if(first.kind!=='source')return
  if(historyShadow.awaitingApply()||historyShadow.hasPendingListTab())flush()
  const undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean;addToUndoStack:(owner:typeof v,origin?:'pending'|'explicit')=>void}
  if(undo.takePending?.(mode)){
    // The previous group is real native typing. Use its existing canonical
    // flush and actual accepted push before acquiring the separate Tab proof.
    flush();undo.addToUndoStack(v,'pending')
  }
  if(editor?.vditor!==owner||!historyEditable())return
  const before=captureListSelectionWitness(mode,pane,source)
  if(before.kind!=='source'||before.anchor!==first.anchor||before.focus!==first.focus)return
  const token=Object.freeze({})
  if(!historyShadow.captureListTab(historySource(),before,token))return
  listTabIntent={owner,token,epoch,mode,outdent};return token
}
function listTabAfter(owner:object,token:object,outdent:boolean,changed:boolean){
  const intent=listTabIntent
  if(!intent||intent.token!==token)return
  listTabIntent=undefined
  if(!changed||intent.owner!==owner||intent.epoch!==epoch||intent.mode!==mode||intent.outdent!==outdent||editor?.vditor!==owner||!historyEditable()){
    historyShadow.cancelListTab(token);return
  }
  const v=editor.vditor,undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean;addToUndoStack:(owner:typeof v,origin?:'explicit')=>void}
  // The actual list owner just ran the original execAfterRender. Consume
  // only that pending native push, and await its already scheduled Markdown
  // callback. No extra parse or timer. The next intervening user action
  // settles this command once if it would otherwise cancel that callback.
  if(undo.takePending?.(mode))undo.addToUndoStack(v,'explicit')
  if(!historyShadow.hasPendingListTab(token))historyShadow.cancelListTab(token)
}
;(window as Window & {localListHistoryTab?:{before:(owner:object,outdent:boolean)=>object|undefined;after:(owner:object,token:object,outdent:boolean,changed:boolean)=>void}}).localListHistoryTab={before:listTabBefore,after:listTabAfter}
function historyAuthorityFrom(value:unknown):HistoryAuthority|undefined{
  const h=value as HistoryAuthority|undefined
  if(!h||typeof h.domain!=='string'||!h.domain||h.domain.length>128||
     !Number.isSafeInteger(h.seq)||h.seq<0||typeof h.editable!=='boolean'||
     !Number.isSafeInteger(h.requestFloor)||h.requestFloor<0)return
  return {domain:h.domain,seq:h.seq,editable:h.editable,requestFloor:h.requestFloor}
}
function clearHistoryRequest(){
  const old=historyReplay
  if(!old)return
  clearTimeout(old.timer);historyReplay=undefined;loading=false
  return old
}
function historyBoundary(owner:object,direction:NativeHistoryDirection,state:NativeHistoryState){
  if(editor?.vditor!==owner||state.mode!==mode||!historyEditable()||!historyAuthority)return
  if(!historyAuthority.editable){
    const s=historyShadow.state()
    if(direction==='undo'?s?.canUndo:s?.canRedo)editor?.tip('\u6587\u6863\u5f53\u524d\u72b6\u6001\u4e0d\u5141\u8bb8\u8de8\u6a21\u5f0f\u5386\u53f2\uff0c\u8bf7\u7a0d\u540e\u518d\u8bd5\u3002',3200)
    return
  }
  if(historyShadow.awaitingApply()||historyShadow.hasPendingPush())flush()
  const prepared=historyShadow.prepare(direction,historySource())
  if(!prepared?.ok){
    if(direction==='undo'&&prepared?.reason==='noUndo'&&historyShadow.missedCrossUndo(historySource()))
      editor?.tip('无法确认切换模式前的选区，不能撤销这一步，即使回到原模式也是如此。文档未改变。',4800)
    return
  }
  const plan=prepared.plan
  if(plan.domain!==historyAuthority.domain||plan.source===source){historyShadow.abortReplay(plan);return}
  // The destination must have a proved projection for *this* mode and
  // selection before the host is asked to change the canonical source.
  const priorTask=emptyTaskProofFailed,priorSerialize=emptyTaskSerializationUnsafe
  let proved=false
  try{
    proved=proveSelectionProjection(mode,plan.source,plan.selection,()=>mode==='ir'?editor!.vditor.lute.Md2VditorIRDOM(plan.source):editor!.vditor.lute.Md2VditorDOM(plan.source),allowMarkdownConversion)
  }catch{}finally{emptyTaskProofFailed=priorTask;emptyTaskSerializationUnsafe=priorSerialize}
  if(!proved){
    historyShadow.abortReplay(plan);editor?.tip('\u65e0\u6cd5\u786e\u8ba4\u6b64\u6a21\u5f0f\u7684\u5386\u53f2\u9009\u533a\uff0c\u539f\u6587\u672a\u4fee\u6539\u3002',3600);return
  }
  const requestId=Math.max(historyRequestId,historyAuthority.requestFloor)+1
  if(!Number.isSafeInteger(requestId)){historyShadow.abortReplay(plan);return}
  historyRequestId=requestId
  const timer=window.setTimeout(()=>{
    if(historyReplay?.requestId!==requestId)return
    // An unanswered request may have been applied. Never guess or submit
    // the opposite operation; request the current authority instead.
    historyReplay.syncing=true;channel.postMessage({type:'historySync',domain:historyReplay.domain,requestId})
    editor?.tip('\u6b63\u5728\u786e\u8ba4\u5386\u53f2\u64cd\u4f5c\uff0c\u8bf7\u7a0d\u5019\u3002',4200)
  },4000)
  historyReplay={plan,requestId,epoch,mode,domain:historyAuthority.domain,prior:source,timer}
  loading=true;permissions()
  channel.postMessage({type:'historyChange',domain:historyReplay.domain,requestId,before:source,next:plan.source})
}
window.localNativeHistory={
  allow(owner,direction,state){
    if(editor?.vditor!==owner||state.mode!==mode)return true
    if(!historyEditable())return false
    if(tableColumns.hasHistory()){
      // On an unavailable lease, do not jump over an older metadata step.
      const a=widthAnchor(state)
      if(!widthAuthority()){
        if(a&&tableColumns.availability(a)[direction])return false
      }else if(tableColumns.consume(direction,settleWidthAnchor()))return false
    }
    if(historyShadow.awaitingApply()||historyShadow.hasPendingListTab())flush()
    return historyEditable()
  },
  availability(owner,state){
    if(editor?.vditor!==owner||state.mode!==mode||!historyEditable()||!historyAuthority?.editable)return
    const s=historyShadow.state()
    const anchor=widthAnchor(state),w=anchor&&tableColumns.hasHistory()?tableColumns.availability(anchor):undefined
    if(s?.source===source&&s.sourceRevision===sourceRevision&&!historyShadow.awaitingApply()&&!historyShadow.hasPendingPush())
      return {undo:s.canUndo||w?.undo,redo:s.canRedo||w?.redo}
    return w
  },
  boundary:historyBoundary,
  receipt(owner,receipt:NativeHistoryReceipt){
    if(editor?.vditor!==owner||loading||!historyAuthority)return
    if(receipt.kind==='snapshot'&&(tableLayout?.records.length||foldLayout.length))
      blockHistoryLayouts.set(receipt.step,layoutPair())
    if(receipt.kind==='apply'&&receipt.phase==='before'){
      const step=receipt.direction==='undo'?receipt.before.nextUndo:receipt.before.nextRedo
      const layout=step&&blockHistoryLayouts.get(step)
      if(layout)useLayout(layout)
    }
    const before=historyShadow.state()
    historyShadow.receipt(receipt,historySource(),historySelection)
    // The native owner itself refreshes the icons on snapshot/apply; do
    // not reenter its resetIcon from inside a receipt.
    if(before!==historyShadow.state()&&receipt.kind==='apply'&&receipt.phase==='after')queueMicrotask(refreshHistory)
  },
}
function flush(serialized?: string) {
  if (loading || readOnly || blocked || composing || !editor) return
  openingConversionGuard=undefined
  const serializedValue = text(serialized)
  if(referenceGapFailed){
    // The same reference node/unique source anchor can no longer be
    // proved. Never apply a previously valid gap witness to edited syntax,
    // code or repeated definitions. Keep original bytes until confirmation.
    openingReferenceGap=undefined;referenceGapFailed=false
    if(serializedValue!==source){compareConversion(source,serializedValue);permissions();return}
  }
  if(mode!=='sv'&&(emptyTaskProofFailed||emptyTaskSerializationUnsafe)){protectEmptyTasks();permissions();return}
  // Merely opening, leaving or saving a normalized preview is not an edit.
  // Undo back to that preview returns the exact original source too.
  const value = headingAliases.get(serializedValue) ?? (openingConversion?.normalized === serializedValue ? openingConversion.original : serializedValue)
  if (mode!=='sv' && ambiguousTableEdit && value!==source) { compareConversion(source,value);permissions();return }
  if (value !== source) {
    if(!historyShadow.awaitingApply())tableColumns.newText()
    adoptSource(value)
    channel.postMessage({type:'change', value,revision:sourceRevision,domain:historyAuthority?.domain})
  }
  historyFlush()
  // A command that follows this flush can safely reuse the exact snapshot.
  // Guarded/ambiguous states intentionally return undefined above.
  return serializedValue
}
function headingSourceAliases(before:string, prior:string, after:string, next:string){
  const aliases=new Map(headingAliases)
  for(const [normalized,original] of [[before,prior],[after,next]] as const){
    const old=aliases.get(normalized)??(openingConversion?.normalized===normalized?openingConversion.original:undefined)
    if(old!==undefined&&old!==original)throw Error('无法无损保留标题的撤销记录，请切到分屏调整。')
    if(normalized!==original)aliases.set(normalized,original)
  }
  let budget=0;for(const [a,b] of aliases)budget+=a.length+b.length
  if(aliases.size>50||budget>16*1024*1024)throw Error('标题调整的原文保护记录已达上限，请切到分屏调整。')
  return aliases
}
function runHeadingAction(action:HeadingAction){
  if(!editor||blocked||readOnly||reading||loading||composing||headingActionsBusy||!headingActionsShown)return
  // Settle native typing first, including a pending Vditor history snapshot.
  // Do not serialize the same rich DOM again within this synchronous command.
  const oldNormalized=flush()
  if(blocked||!editor||oldNormalized===undefined)return
  const current=editor,v=current.vditor, prior=source, commandEpoch=epoch, commandMode=mode
  const sourceSnapshot=commandAstSnapshot()
  const render=createCommandAstRenderer(commandAstCache,sourceSnapshot,md=>v.lute.RenderJSON(md))
  const stillCurrent=()=>editor===current&&epoch===commandEpoch&&mode===commandMode&&sourceRevision===sourceSnapshot.sourceRevision&&source===prior&&!blocked&&!readOnly&&!reading&&!loading&&!composing
  const snapshot=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean}
  const commitUndo=()=>{snapshot?.takePending?.(mode);snapshot?.addToUndoStack(v)}
  let rollback:(()=>void)|undefined
  try{
    const result=changeHeadingLevels(prior,headingBaseline?.text,action,render,headingBaselineCache,sourceSnapshot)
    if(result.sourceSnapshot!==sourceSnapshot||!stillCurrent())throw Error('文档已发生变化，标题调整未执行，请重试。')
    const note=result.unmatched?'；'+result.unmatched+' 个无法确认原级别的标题保留现状':''
    if(!result.changed){current.tip('没有需要调整的标题'+note,2500);return}
    if(mode==='sv'){
      const area=v.sv!.element,start=area.selectionStart,end=area.selectionEnd,direction=area.selectionDirection,top=area.scrollTop
      commitUndo()
      current.setValue(result.text,false)
      area.focus({preventScroll:true});area.setSelectionRange(result.mapPosition(start),result.mapPosition(end),direction);area.scrollTop=top
      commitUndo();flush()
    }else{
      const pane=v[mode]!.element
      if(ambiguousTableEdit)throw Error('当前 Markdown 格式尚未确认，原文未修改。')
      const project=()=>mode==='ir'?v.lute.Md2VditorIRDOM(result.text):v.lute.Md2VditorDOM(result.text)
      commitUndo()
      const dom=adjustHeadingDom(pane,project,result.levels,mode==='ir',result.directAtx,result.beforeLevels);rollback=dom.rollback
      const normalized=text()
      // changeHeadingLevels already checked the full AST of precisely prior ->
      // result.text. Reuse that proof only for exact serializer matches; any
      // accepted normalization still receives the original complete AST check.
      const sameVerifiedSource=oldNormalized===prior&&normalized===result.text
      if(ambiguousTableEdit||(!sameVerifiedSource&&!sameHeadingDocument(oldNormalized,normalized,result.levels,render)))throw Error('编辑区不能无损显示此标题调整，原文未修改；请切到分屏处理。')
      const aliases=headingSourceAliases(oldNormalized,prior,normalized,result.text)
      ;(current as Vditor & {localCommitHeadingChange():void}).localCommitHeadingChange()
      dom.focus();commitUndo()
      headingAliases.clear();aliases.forEach((original,key)=>headingAliases.set(key,original))
      tableColumns.newText();adoptSource(result.text);rollback=undefined
      channel.postMessage({type:'change',value:source,revision:sourceRevision,domain:historyAuthority?.domain})
      historyFlush()
    }
    current.tip('已调整 '+result.changed+' 个标题'+note,2500)
  }catch(e){rollback?.();current.tip(e instanceof Error?e.message:String(e),4200)}
}
// Block gestures are opt-in. The host keeps its existing lease, dirty and
// history owners; this adapter never trusts the overlay's selection as a write.
const blockEditable=()=>historyEditable()&&!navigationHold&&historyAuthority?.editable===true
// Isolated preview operations must not poison the live task-list writer's
// protection flags. The original wrappers intentionally share those flags.
function blockProjection<T>(read:()=>T):T|undefined{
  const task=emptyTaskProofFailed,serial=emptyTaskSerializationUnsafe
  if(task||serial)return
  try{const result=read();return !emptyTaskProofFailed&&!emptyTaskSerializationUnsafe?result:undefined}
  catch{return}
  finally{emptyTaskProofFailed=task;emptyTaskSerializationUnsafe=serial}
}
// The expensive alias witness belongs only to a sampled revision and its
// actual serialized rich view. Canonical gestures do not run another parser.
let selectionAliasSample:{raw:string;view:string;revision:number;epoch:number;mode:Mode;checked:boolean;proof?:SelectionProjectionAlias}|undefined
function selectionProjectionAlias(){
  const s=selectionAliasSample
  if(!s||!editor||s.raw!==source||s.revision!==sourceRevision||s.epoch!==epoch||s.mode!==mode||mode==='sv'||s.raw===s.view||
     !allowMarkdownConversion||ambiguousTableEdit||emptyTaskProofFailed||emptyTaskSerializationUnsafe||openingReferenceGap||referenceGapFailed||
     (headingAliases.get(s.view)??(openingConversion?.normalized===s.view?openingConversion.original:s.view))!==source)return
  if(!s.checked){
    s.checked=true
    s.proof=blockProjection(()=>proveSelectionProjectionAlias(s.raw,s.view,s.revision,md=>editor!.vditor.lute.RenderJSON(md)))
  }
  return s.proof
}
const blockHost:BlockControlsOwner={
  current:blockEditable,visible:()=>historyEditable()&&!navigationHold&&!!historyAuthority,pane:()=>editor?.vditor[mode]?.element,
  notice:message=>editor?.tip(message,3300),
  identity(){
    if(!editor||!blockEditable())return
    return {source,revision:sourceRevision,epoch,mode,domain:historyAuthority!.domain,authoritySeq:historyAuthority!.seq,pane:editor.vditor[mode]!.element}
  },
  sample(){
    if(!editor||!blockEditable())return
    if(mode==='sv'&&source.includes('\r')){editor.tip('此文档含特殊换行，块操作未改动原文。',3000);return}
    const view=flush()
    if(!blockEditable()||view===undefined)return
    const prev=selectionAliasSample
    if(!prev||prev.raw!==source||prev.view!==view||prev.revision!==sourceRevision||prev.epoch!==epoch||prev.mode!==mode)
      selectionAliasSample={raw:source,view,revision:sourceRevision,epoch,mode,checked:false}
    const v=editor.vditor
    return {source,revision:sourceRevision,epoch,mode,domain:historyAuthority!.domain,authoritySeq:historyAuthority!.seq,pane:v[mode]!.element,render:md=>v.lute.RenderJSON(md)}
  },
  model(owner,exactParagraphs){
    // sample() has already settled the current input. Caller and document
    // identity checks still own permission; the AST is read-only evidence.
    if(!nativeOwnerCurrent(owner))return {ok:false,reason:'stale'}
    return currentBlockModels.resolve(commandAstSnapshot(),commandAstCache,owner.render,exactParagraphs)
  },
  index(node,model){
    if(!editor||mode==='sv'||source!==model.source||sourceRevision!==model.revision)return
    const v=editor.vditor,pane=v[mode]!.element
    if(node.parentElement!==pane||pane.children.length!==model.blocks.length)return
    const i=Array.prototype.indexOf.call(pane.children,node) as number,b=model.blocks[i]
    if(!b)return
    // Gesture hit is geometric, identity is not: verify the raw source block
    // against that exact rendered sibling, never search the source for a label.
    const parsed=blockProjection(()=>mode==='ir'?v.lute.VditorIRDOM2Md(node.outerHTML):v.lute.VditorDOM2Md(node.outerHTML))
    if(parsed===undefined)return
    const strip=(s:string)=>s.replace(/\n+$/,''),raw=strip(source.slice(b.start,b.end))
    if(strip(parsed)===raw)return i
    // Benign serializer normalization is not evidence of a different block.
    // The projection must prove this exact sibling's source and full AST.
    if(allowMarkdownConversion&&b.movable&&b.type!=='NodeTable'&&blockProjection(()=>{
      const normalized=strip(parsed),render=(s:string)=>v.lute.RenderJSON(s)
      return proveBlockMoveProjection(raw,normalized,model.revision,render)
    }))return i
    if(b.protected&&b.movable&&b.type==='NodeList'){
      // Only this AST-proved complete fold subtree may restore its known
      // blank-line normalization; no fuzzy list text or partial-item match.
      const canonical=strip(parsed),fold=blockProjection(()=>restoreFoldSpacing(canonical,foldSpacing(raw,canonical)))
      if(fold===raw&&blockProjection(()=>v.lute.Md2HTML(raw)===v.lute.Md2HTML(canonical)))return i
    }
    // A GFM table often serializes with different padding. Trust only this
    // established table's DOM identity plus its unchanged full row spelling.
    if(b.type==='NodeTable'&&tableLayout){
      const table=node.matches('table')?node:node.querySelector('table')
      const rec=table&&tableLayout.byNode.get(table)
      if(rec&&rec.original===raw&&strip(parsed)===rec.aligned)return i
      // Undo/redo replaces the live tables. Reuse the existing table source
      // proof (uniqueness/neighbour evidence), not the new table's ordinal.
      // The full restored document must still equal the command base.
      if(table&&blockProjection(()=>{
        let witnessed=false
        const found=restoreTableStyles(editor!.getValue(),tableLayout!,tableNodes(),(candidate,original,aligned)=>{
          if(candidate===table&&original===raw&&aligned===strip(parsed))witnessed=true
        })
        if(!witnessed||found.ambiguous)return false
        const canonical=strip(found.text)+(source.match(/\n+$/)?.[0]??'')
        const restored=restoreFoldSpacing(canonical,foldLayout)
        return restored===source&&(restored===canonical||v.lute.Md2HTML(restored)===v.lute.Md2HTML(canonical))
      }))return i
    }
  },
  apply(owner,plan,scope){
    if(!editor||!blockEditable()||source!==plan.baseText||sourceRevision!==plan.baseRevision||
      epoch!==owner.epoch||mode!==owner.mode||historyAuthority?.domain!==owner.domain||owner.pane!==editor.vditor[mode]?.element)return false
    const inline=typeof scope==='object'?scope:undefined,whole=inline?.kind==='whole-blocks',strictInline=inline?.kind==='inline-marks'&&inline.requireExact
    const current=editor,v=current.vditor,pane=owner.pane,prior=source,next=plan.expectedText
    const baseAstSnapshot=!scope&&plan.operation==='move'?commandAstSnapshot():undefined
    const exact=()=>!ambiguousTableEdit&&!emptyTaskProofFailed&&!emptyTaskSerializationUnsafe&&!referenceGapFailed
    // Match getMarkdown + the persisted terminal LF policy before touching
    // the live view. No aliases may silently map the expected text elsewhere.
    const seen=text(),resolve=(value:string)=>headingAliases.get(value)??(openingConversion?.normalized===value?openingConversion.original:value)
    if(!exact()||resolve(next)!==next||strictInline&&seen!==prior)return false
    const aliasBase=inline&&seen!==prior&&selectionProjectionAlias()
    const aliasInline=!!aliasBase&&aliasBase.raw===prior&&aliasBase.projected===seen&&resolve(seen)===prior
    let aliasCandidate:SelectionProjectionAlias|undefined
    const candidateAlias=(md:string,projected:string)=>{
      if(!aliasInline||md!==next)return false
      if(aliasCandidate?.raw===md&&aliasCandidate.projected===projected)return true
      aliasCandidate=blockProjection(()=>proveSelectionProjectionAlias(md,projected,owner.revision,owner.render))
      return !!aliasCandidate
    }
    let write=next,normalized=false,moveAlias:Map<string,string>|undefined,priorAliases:Map<string,string>|undefined,viewExpected=next,focusAfter=Math.min(plan.start,next.length)
    const formattedMove=mode!=='sv'&&!!(tableLayout?.records.length||foldLayout.length)
    if(whole&&(plan.operation!=='move'||seen!==prior||formattedMove||mode==='sv'||!document.hasFocus()||historyAuthority?.seq!==owner.authoritySeq))return false
    const previousLayout=layoutPair()
    // Like a fresh mount, establish provenance from the AST-proved *candidate*
    // and its own generated tree. No ordinal guesses about the old pane and
    // no acceptance of formatting differences outside the proven transaction.
    // Historical native snapshots can rebuild the entire DOM. If two tables
    // normalize identically but spell cells differently, prove reconstruction
    // without any live-node identity; ambiguous twin tables must fail closed.
    const replayable=(layout:TableStyles,serialized:string,nodes:Element[])=>{
      if(![...layout.byContent.values()].some(group=>group.some(r=>r.original!==group[0].original)))return true
      const actual=restoreTableStyles(serialized,layout,nodes)
      const replay=restoreTableStyles(serialized,{...layout,byNode:new WeakMap()},nodes)
      return !actual.ambiguous&&!replay.ambiguous&&actual.text===replay.text
    }
    const moveLayout=(md:string,serialized:string,nodes:Element[])=>{
      const tables=rememberTables(md,serialized,nodes,mode==='ir')
      const got=restoreTableStyles(serialized,tables,nodes)
      if(got.ambiguous||!replayable(tables,serialized,nodes))return
      const aligned=got.text.replace(/\n+$/,'')+(md.match(/\n+$/)?.[0]??'')
      const folds=foldSpacing(md,aligned)
      const restored=restoreFoldSpacing(aligned,folds)
      if(restored!==aligned&&v.lute.Md2HTML(restored)!==v.lute.Md2HTML(aligned))return
      if(restored!==md&&!candidateAlias(md,restored)&&!(scope==='selected-fold'&&md===next&&proveSelectionFoldProjection(plan,restored,owner.render))&&
        !(plan.operation==='move'&&allowMarkdownConversion&&proveBlockMoveProjection(md,restored,owner.revision,owner.render)))return
      return {tables,folds,view:restored}
    }
    if(mode!=='sv'){
      if(formattedMove&&((!inline&&plan.operation!=='move'&&scope!=='selected-content'&&scope!=='selected-fold')||
        seen!==prior&&!aliasInline&&!(plan.operation==='move'&&allowMarkdownConversion&&resolve(seen)===prior&&
          blockProjection(()=>proveBlockMoveProjection(prior,seen,owner.revision,owner.render)))||
        tableLayout&&!replayable(tableLayout,current.getValue(),tableNodes())))return false
      const projected=blockProjection(()=>{
        const html=mode==='ir'?v.lute.Md2VditorIRDOM(next):v.lute.Md2VditorDOM(next)
        // Share one inert candidate DOM between the positional witness and
        // table spelling proof. Detached image/media nodes must not load.
        const detached=inline||formattedMove?document.createElement('template').content.ownerDocument.createElement('div'):undefined
        if(detached)detached.innerHTML=html
        if(inline&&(!detached||!inline.verify(detached,true,false)))return
        const serialized=mode==='ir'?v.lute.VditorIRDOM2Md(html):v.lute.VditorDOM2Md(html)
        // The pinned rich getMarkdown applies code160to32 *after* Lute;
        // direct Lute serialization retains NBSP. Match the real view only
        // inside this already witnessed alias path (never change raw source).
        const md=aliasInline?selectionAliasViewMarkdown(serialized):serialized
        if(formattedMove)return moveLayout(next,md,Array.from(detached!.querySelectorAll('table')))?.view
        return md.replace(/\n+$/,'')+(prior.match(/\n+$/)?.[0]??'')
      })
      // A group move has no permission to normalize any existing Markdown.
      if((whole||strictInline)&&projected!==next)return false
      // Inline marks have no permission to normalize surrounding gaps, numbering,
      // checkboxes or any other source bytes. Restore verified table layout only.
      if(inline&&(seen!==prior||projected!==next)){
        if(!aliasInline||projected===undefined||projected===seen||projected!==next&&!candidateAlias(next,projected))return false
        // Both alias endpoints are valid raw-source projections. Keep the
        // source candidate unchanged; register the exact native undo views.
        try{moveAlias=headingSourceAliases(seen,prior,projected,next)}catch{return false}
        viewExpected=projected
      }else if(scope==='selected-fold'&&seen===prior&&projected!==undefined&&projected!==next&&proveSelectionFoldProjection(plan,projected,owner.render)){
        // A split nested list may acquire a canonical blank separator. The
        // plan already covers that root; no surrounding Markdown is changed,
        // and a reopen can render the resulting persisted bytes directly.
        write=projected;viewExpected=projected
      }else if(seen!==prior||projected!==next){
        // Narrow exception for an explicitly opted-in document. A recorded
        // opening alias must already account for any noncanonical live input;
        // never adopt an arbitrary DOM reading as the current source.
        if(!allowMarkdownConversion||projected===undefined||resolve(seen)!==prior||
          projected===seen)return false
        const localScope=seen===prior||(openingConversion?.original===prior&&openingConversion.normalized===seen&&
          !!proveParagraphGapProjection(prior,seen,{start:plan.start,end:plan.end},owner.render))
        const gap=projected===next?undefined:proveParagraphGapProjection(next,projected,{start:plan.start,end:plan.start+plan.replacement.length},owner.render)
        const mapped=projected===next?focusAfter:gap?.project(focusAfter)
        if(localScope&&mapped!==undefined&&resolve(projected)===projected){
          const toDom=(md:string)=>mode==='ir'?v.lute.Md2VditorIRDOM(md):v.lute.Md2VditorDOM(md)
          const proved=(md:string,at:number)=>blockProjection(()=>proveSelectionProjection(mode,md,
            {kind:'source',mode,anchor:at,focus:at},()=>toDom(md),true))===true
          if(proved(prior,plan.start)&&proved(projected,mapped)){
            write=projected;viewExpected=projected;focusAfter=mapped;normalized=true
          }
        }
        if(!normalized){
          // Formatting outside the move or selection-fold is not permission to delete it.
          // Preserve all raw bytes via the existing native-history alias
          // mechanism, provided BOTH projected endpoints have the same
          // complete AST and only benign whitespace differs.
          if((plan.operation!=='move'&&scope!=='selected-fold')||formattedMove&&plan.operation!=='move'||
             !proveBlockMoveProjection(prior,seen,owner.revision,owner.render)||
             !proveBlockMoveProjection(next,projected,owner.revision,owner.render))return false
          try{moveAlias=headingSourceAliases(seen,prior,projected,next)}catch{return false}
          viewExpected=projected
        }
      }
    }else if(seen!==prior||!(pane instanceof HTMLTextAreaElement)||pane.value!==prior||next.includes('\r'))return false
    const undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean;localHistoryState?:(mode:Mode)=>NativeHistoryState;addToUndoStack:(owner:typeof v,origin?:'pending'|'explicit')=>void}
    const mark=()=>{undo.takePending?.(mode);undo.addToUndoStack(v)}
    const stable=()=>editor===current&&blockEditable()&&epoch===owner.epoch&&mode===owner.mode&&source===prior&&sourceRevision===owner.revision&&historyAuthority?.domain===owner.domain
    if(!stable())return false
    const scroll=pane.scrollTop
    const focusAt=(md:string,offset:number)=>{
      const at=Math.min(offset,md.length)
      if(restoreSelectionWitness(mode,pane,md,{kind:'source',mode,anchor:at,focus:at},normalized))return true
      pane.focus({preventScroll:true});return false
    }
    // Settle only the pending native typing group (same protocol as list Tab).
    // An unconditional before-snapshot after focusAt() creates a caret-only
    // native step between consecutive block commands at different positions.
    // Each accepted command must add one content step, not a second undo stop.
    if(undo.takePending?.(mode)){undo.addToUndoStack(v,'pending');flush()}
    if(!stable())return false
    if(inline?!inline.verify(pane,false,true):!focusAt(prior,plan.start)&&normalized)return false
    const wholeHistory=inline?.kind==='whole-blocks'?Object.freeze({}):undefined
    if(wholeHistory&&inline?.kind==='whole-blocks'){
      if(historyShadow.awaitingApply()||historyShadow.hasPendingListTab())flush()
      const captured=historySelection(),wanted=inline.before
      if(!stable()||!document.hasFocus()||historyAuthority?.seq!==owner.authoritySeq||captured.kind!=='source'||wanted.kind!=='source'||captured.anchor!==wanted.anchor||captured.focus!==wanted.focus||
        !historyShadow.captureWholeMove(historySource(),captured,wholeHistory,write,inline.after))return false
    }else captureHistory(pane)
    if(!undo.localHistoryState?.(mode).current)mark() // only an unseeded native stack
    // setValue(..., false) is the native method which preserves the previous
    // undo stack. It schedules rendering but does not emit an input event.
    try{
      const seed=formattedMove&&undo.localHistoryState?.(mode).current
      if(seed)blockHistoryLayouts.set(seed,previousLayout)
      current.setValue(write,false)
      if(formattedMove){
        const proof=blockProjection(()=>moveLayout(write,current.getValue(),tableNodes()))
        if(!proof)throw Error('block source layout')
        useLayout(proof)
      }
      if(text()!==viewExpected||!exact()||!stable()||
        (moveAlias?(moveAlias.get(viewExpected)??resolve(viewExpected)):resolve(write))!==write)throw Error('block projection')
      if(inline?!inline.verify(pane,true,true):!focusAt(write,focusAfter)&&normalized)throw Error('block selection')
      if(whole&&(!document.hasFocus()||document.activeElement!==pane||historyAuthority?.seq!==owner.authoritySeq))throw Error('group owner')
      pane.scrollTop=scroll
      if(moveAlias){priorAliases=new Map(headingAliases);headingAliases.clear();moveAlias.forEach((raw,key)=>headingAliases.set(key,raw))}
      mark();flush();refreshHistory()
      const committed=source===write
      if(wholeHistory)historyShadow.cancelWholeMove(wholeHistory)
      // Reuse only the exact, actually committed candidate. Projection aliases,
      // normalization, formatted moves, later owner changes and history replay
      // are intentionally excluded from this first experiment. Cache failure is
      // only a miss; it cannot change an already accepted edit or undo step.
      if(committed&&baseAstSnapshot&&!scope&&!formattedMove&&!moveAlias&&!aliasInline&&!normalized&&seen===prior&&
        write===next&&viewExpected===next&&editor===current&&blockEditable()&&epoch===owner.epoch&&mode===owner.mode&&
        historyAuthority?.domain===owner.domain&&pane===current.vditor[mode]?.element&&sourceRevision===owner.revision+1){
        try{promoteVerifiedPlainMove(commandAstCache,plan,owner.render,baseAstSnapshot,commandAstSnapshot())}catch{/* cache miss */}
      }
      return committed
    }catch{
      if(wholeHistory)historyShadow.cancelWholeMove(wholeHistory)
      // In particular, do not publish a partially projected view to the
      // host. Only roll back while this exact document is still the owner.
      if(stable()){if(priorAliases){headingAliases.clear();priorAliases.forEach((raw,key)=>headingAliases.set(key,raw))}current.setValue(prior,false);if(formattedMove)useLayout(previousLayout);undo.takePending?.(mode);if(inline)inline.verify(pane,false,true);else focusAt(prior,plan.start);pane.scrollTop=scroll}
      return false
    }
  }
}
const blockControls=installBlockControls(root,blockHost)
function nativeOwnerCurrent(owner:NonNullable<ReturnType<typeof blockHost.sample>>){
 return !!editor&&blockEditable()&&source===owner.source&&sourceRevision===owner.revision&&epoch===owner.epoch&&mode===owner.mode&&historyAuthority?.domain===owner.domain&&editor.vditor[mode]?.element===owner.pane
}
const selectionContext=installSelectionToolbar(root,{...blockHost,nativeOwnerCurrent,
 index(node,model){
  // Only the selection controller may use this extra positional witness;
  // block drag/move and unrelated controls retain their original index rule.
  const proof=selectionProjectionAlias(),pane=editor?.vditor[mode]?.element
  if(proof&&pane&&node.parentElement===pane&&pane.children.length===model.blocks.length&&model.source===proof.raw&&model.revision===proof.revision){
   const i=Array.prototype.indexOf.call(pane.children,node) as number,b=model.blocks[i],v=editor!.vditor.lute
   if(b){
    const projected=blockProjection(()=>mode==='ir'?v.VditorIRDOM2Md(node.outerHTML):v.VditorDOM2Md(node.outerHTML))
    if(projected!==undefined&&proof.matchesRoot(i,model.source.slice(b.start,b.end),projected.replace(/\n+$/,'')))return i
   }
  }
  return blockHost.index(node,model)
 },
 exactInlineBase(owner){
  // Only explicit commands may change source. A known lossy opening alias (such
  // as lowercase checked tasks) cannot authorize subsequent rich mark edits.
  return nativeOwnerCurrent(owner)&&(mode==='sv'||!ambiguousTableEdit&&!emptyTaskProofFailed&&!emptyTaskSerializationUnsafe&&!openingReferenceGap&&!referenceGapFailed&&
   (!(openingConversion?.original===source&&openingConversion.normalized!==source)&&
    !Array.from(headingAliases).some(([v,raw])=>raw===source&&v!==source)||!!selectionProjectionAlias()))
 },
 exactInlineProjection(owner){
  if(!nativeOwnerCurrent(owner))return false
  if(mode==='sv')return owner.pane instanceof HTMLTextAreaElement&&owner.pane.value===source
  const sample=selectionAliasSample
  return source.length<=32768&&!tableLayout?.records.length&&!foldLayout.length&&
    !!sample&&sample.raw===source&&sample.view===source&&sample.revision===sourceRevision&&sample.epoch===epoch&&sample.mode===mode
 },
 exactInlineCandidate(owner,next){
  if(!nativeOwnerCurrent(owner))return false
  if(mode==='sv')return owner.pane instanceof HTMLTextAreaElement&&owner.pane.value===source
  if(!editor||source.length>32768||next.length>32768||tableLayout?.records.length||foldLayout.length)return false
  const v=editor.vditor.lute,currentMode=mode,terminal=source.match(/\n+$/)?.[0]??''
  // Same detached rich projection as the existing transaction. This is a
  // capability only; apply() independently repeats source and view checks.
  const projected=blockProjection(()=>{
    const html=currentMode==='ir'?v.Md2VditorIRDOM(next):v.Md2VditorDOM(next)
    const md=currentMode==='ir'?v.VditorIRDOM2Md(html):v.VditorDOM2Md(html)
    return md.replace(/\n+$/,'')+terminal
  })
  return projected===next&&nativeOwnerCurrent(owner)
 },
 exactAliasObserved(raw,observed){return raw===observed||!!selectionProjectionAlias()&&selectionAliasObserved(raw,observed)},
 gestureIdentity(){
  if(!editor||!blockEditable())return
  return {pane:editor.vditor[mode]!.element,mode,epoch,domain:historyAuthority!.domain}
 },
 // A routine conditional GET may suspend the history lease without changing
 // the visible document. This identity retains only the *display* witness:
 // sample(), apply(), native format and history still require blockEditable.
 presentationIdentity(){
  if(!editor||!historyEditable()||navigationHold||!historyAuthority||
     !historyAuthority.editable&&!outlineDuringRoutineCheck)return
  return {pane:editor.vditor[mode]!.element,mode,epoch,domain:historyAuthority.domain,source,revision:sourceRevision}
 },
 settleNative(pane,force,discard=false){
  if(!editor||!blockEditable()||mode==='sv'||editor.vditor[mode]?.element!==pane)return
  const settle=mode==='wysiwyg'?bridge.localSettleWysToolbar:bridge.localSettleIRToolbar
  if(discard){settle?.(editor.vditor,false,true);return}
  if(!pane.isContentEditable||!pane.contains(document.activeElement))return
  const selection=document.getSelection()
  if(selection?.rangeCount!==1)return
  const range=selection.getRangeAt(0)
  if(!pane.contains(range.commonAncestorContainer))return
  const target=range.startContainer instanceof Element?range.startContainer:range.startContainer.parentElement
  // A plain caret click consumes only an already queued compact-strip
  // refresh. Never manufacture another link/image/properties operation.
  if(range.collapsed){
    const block=target?.closest('p,li,blockquote')
    const special=target?.closest('a,img,input,pre,code,h1,h2,h3,h4,h5,h6,table,.vditor-wysiwyg__block,[contenteditable=false],[data-type="link-ref"],[data-type="footnotes-ref"],[data-type="footnotes-block"],.vditor-toc')
    // Ancestors *outside* the editable pane are not its selected content.
    if(mode==='ir'||!block||!pane.contains(block)||special&&special!==pane&&pane.contains(special))return
  }
  settle?.(editor.vditor,force&&!range.collapsed)
 },
 serializeInlineProbe(html){
  if(!editor||mode==='sv'||!blockEditable())return
  const lute=editor.vditor.lute
  return blockProjection(()=>mode==='ir'?lute.VditorIRDOM2Md(html):lute.VditorDOM2Md(html))
 },
 // Consecutive floating-toolbar clicks are separate explicit commands,
 // not one debounced typing group. Only settle the actual pending native
 // snapshot; source transactions already record their own history.
 prepareNativeFormat(owner){
  if(!editor||!nativeOwnerCurrent(owner))return false
  const v=editor.vditor,undo=v.undo as typeof v.undo & {takePending?:(mode:string)=>boolean;addToUndoStack:(owner:typeof v,origin?:'pending'|'explicit')=>void}
  if(undo.takePending?.(mode))undo.addToUndoStack(v,'pending')
  captureHistory(owner.pane);return blockEditable()
 },
 finishNativeFormat(owner){
  if(!editor||!blockEditable()||epoch!==owner.epoch||mode!==owner.mode||historyAuthority?.domain!==owner.domain||editor.vditor[mode]?.element!==owner.pane)return
  const v=editor.vditor,undo=v.undo as typeof v.undo & {takePending?:(mode:string)=>boolean;addToUndoStack:(owner:typeof v,origin?:'pending'|'explicit')=>void}
  if(undo.takePending?.(mode))undo.addToUndoStack(v,'explicit')
 },
 canNativeFormat(command){
  if(!editor||!blockEditable())return false
  if(!['bold','italic','strike'].includes(command))return true
  const gap=!!openingReferenceGap&&liveReferenceGap()
  return mode==='sv'||!ambiguousTableEdit&&!emptyTaskProofFailed&&!emptyTaskSerializationUnsafe&&!referenceGapFailed&&
   (!openingReferenceGap||gap)&&
   (!(openingConversion?.original===source&&openingConversion.normalized!==source)||allowMarkdownConversion&&gap)&&
   !Array.from(headingAliases).some(([v,raw])=>raw===source&&v!==source)
}})
// Forward only a real native clipboard gesture and the current authority.
// The owner cancels its older conversion without modifying native copy,
// selection, editor input, or history.
for(const name of ['copy','cut'] as const)window.addEventListener(name,e=>{
  if(e.isTrusted&&historyAuthority?.domain)channel?.postMessage({type:'copyIntent',domain:historyAuthority.domain})
},true)
window.addEventListener('copy',e=>blockControls.copyTo(e),true)
function permissions() {
  tableColumns.sync()
  if (!editor) return
  blockControls.sync()
  selectionContext.invalidate()
  if (readOnly || blocked || historyReplay || reading) clearPasteNotice()
  if (readOnly || blocked || historyReplay) {
    editor.disabled()
    if (mode === 'sv') {
      editor.vditor.sv!.element.disabled = false
      editor.vditor.sv!.element.readOnly = true
    }
  } else {
    editor.enable()
    editor.vditor.sv!.element.readOnly = false
  }
  root.classList.toggle('locked', readOnly || blocked || !!historyReplay)
  guard.hidden = !blocked || readOnly
  nativePopovers.updateHeadingOptions(headingActionsShown,headingActionsBusy||blocked||readOnly||reading||loading||composing)
}
function protectEmptyTasks(){
  openingConversionGuard=undefined
  blocked=true;guard.replaceChildren()
  const note=document.createElement('span')
  note.textContent='无法安全保留空任务列表，已保护原文。请切换分屏预览直接编辑原文。'
  guard.append(note)
}
function compareConversion(before: string, after: string) {
  openingConversionGuard=undefined
  blocked = before !== after
  guard.replaceChildren()
  if (!blocked) return
  const details = document.createElement('details')
  const summary = document.createElement('summary')
  summary.textContent = '此模式会调整 Markdown 格式，已保护原文。查看差异'
  details.append(summary)
  let index = 0
  while (index < before.length && before[index] === after[index]) index++
  const compare = document.createElement('pre')
  compare.textContent = ['原文：' + before.slice(Math.max(index-45, 0), index+125), '转换：' + after.slice(Math.max(index-45, 0), index+125)].join('\n')
  details.append(compare)
  const accept = document.createElement('button')
  accept.textContent = '允许转换'
  if(ambiguousTableEdit)summary.textContent='无法准确匹配编辑前后的表格，原文已保留。查看格式差异'
  accept.onclick = () => {
    openingConversionGuard=undefined
    if(ambiguousTableEdit && editor && mode!=='sv')tableLayout=rememberTables(after,editor.getValue(),tableNodes(),mode==='ir')
    ambiguousTableEdit=false;blocked=false;permissions();flush()
  }
  const note = document.createElement('span')
  note.textContent = '切到分屏可直接编辑原文'
  guard.append(details, note, accept)
}
// A queued upload belongs to the user's original editing intent. Native
// browser input, caret moves and a new explicit drop target invalidate it;
// the prior upload's own DOM/selection changes must not cancel the next
// image of a consecutive clipboard sequence.
let uploadIntent=0
let applyingUpload=false
const invalidateUploadIntent=()=>{if(!applyingUpload)uploadIntent++}
window.addEventListener('pointerdown',e=>{
  if(e.isTrusted&&e.target instanceof Node&&root.contains(e.target)){
    if(historyEditable()&&historyShadow.hasPendingListTab())flush()
    invalidateUploadIntent()
  }
},true)
window.addEventListener('input',e=>{
  const pane=editor?.vditor[mode]?.element
  if(e.isTrusted&&e.target instanceof Node&&pane?.contains(e.target))invalidateUploadIntent()
},true)
window.addEventListener('keydown',e=>{
  const pane=editor?.vditor[mode]?.element
  if(!e.isTrusted||!(e.target instanceof Node)||!pane?.contains(e.target))return
  const key=e.key.toLowerCase(),modifier=e.ctrlKey||e.metaKey||e.altKey
  if(/^(arrow(?:up|down|left|right)|home|end|pageup|pagedown|delete|backspace|enter|tab)$/.test(key)||
     (!modifier&&key.length===1)||((e.ctrlKey||e.metaKey)&&['a','x','z','y'].includes(key)))invalidateUploadIntent()
},true)
window.addEventListener('compositionstart',e=>{if(e.isTrusted)invalidateUploadIntent()},true)
let uploadQueue=Promise.resolve()
function upload(files:File[],prepare?:()=>Promise<PictureFragment|undefined>) {
  const pasted=!!prepare
  let fragment:PictureFragment|undefined
  const start=epoch,intent=uploadIntent
  // Queue rapid successive images instead of letting slower uploads overtake
  // the first insertion and steal the typing line.
  const run=async()=>{
    if(start!==epoch||intent!==uploadIntent||blocked||readOnly||reading||loading||composing||!editor)return
    try {
      if(prepare){
        fragment=await prepare()
        if(!fragment)return
        files=fragment.files
      }
      for (const group of fragment?[files]:files.map(f=>[f])) {
        const current:Vditor=editor,currentMode=mode
        const undo=current.vditor.undo as typeof current.vditor.undo & {takePending?:(name:string)=>boolean}
        // Settle the preceding native typing/Enter history and synchronous
        // serialized source BEFORE recording the position. Its delayed
        // afterRender callback must not look like a new user edit mid-upload.
        if(undo?.takePending?.(currentMode))undo.addToUndoStack(current.vditor)
        flush()
        if(blocked||intent!==uploadIntent)return
        const prior=source,pane=current.vditor[currentMode]!.element
        const selection=document.getSelection()
        const initialRange=currentMode!=='sv'&&selection?.rangeCount&&pane.contains(selection.anchorNode)&&pane.contains(selection.focusNode)?
          selection.getRangeAt(0).cloneRange():undefined
        const focused=pasted&&document.hasFocus()&&pane.contains(document.activeElement)
        const initialOffset=currentMode==='sv'?[(pane as HTMLTextAreaElement).selectionStart,(pane as HTMLTextAreaElement).selectionEnd]:undefined
        const blockFragment=fragment&&!fragment.pure&&blockPictureMarkdown(fragment.render(files.map(()=> 'asset.png')))
        if(blockFragment&&currentMode!=='sv'&&!supportedBlockPictureRange(pane)&&!wholePastePane(pane)){
          throw new Error('此处无法完整保留多段图文的结构。原文未修改，请粘贴到普通段落或分屏源码。')
        }
        const paths:string[]=[]
        for(const file of group){
          if(start!==epoch||intent!==uploadIntent||readOnly||reading||blocked||loading||composing||editor!==current)
            throw new Error('编辑状态已变化，未插入图文，请重新粘贴。')
          try{
            const path=await request('upload',file)
            if(typeof path!=='string'||/[\r\n<>]/.test(path))throw new Error('图片路径无效')
            paths.push(pasted?withPastedImageScale(path):path)
          }catch(error){
            // A failed image occupies its own slot. A stale/denied editor
            // is not an image failure: never commit to it, even partially.
            if(!pasted||!fragment||!(error instanceof Error)||!('skipImage' in error&&error.skipImage===true))throw error
            paths.push('')
          }
        }
        if(start!==epoch||intent!==uploadIntent||readOnly||reading||blocked||loading||composing||editor!==current)
          throw new Error('编辑状态已变化，未插入图文，请重新粘贴。')
        flush()
        if(blocked||source!==prior)throw new Error('编辑状态已变化，请重新插入图片')
        if(focused&&(!document.hasFocus()||!pane.contains(document.activeElement)))throw new Error('编辑焦点已变更，未插入图文。')
        if(initialOffset&&((pane as HTMLTextAreaElement).selectionStart!==initialOffset[0]||(pane as HTMLTextAreaElement).selectionEnd!==initialOffset[1]))
          throw new Error('光标位置已变化，请重新插入图片')
        if(initialRange&&(!selection?.rangeCount||
          selection.getRangeAt(0).compareBoundaryPoints(Range.START_TO_START,initialRange)!==0||
          selection.getRangeAt(0).compareBoundaryPoints(Range.END_TO_END,initialRange)!==0))
          throw new Error('光标位置已变化，请重新插入图片')
        const name = (group[0]?.name||'图片').replace(/[\[\]\\\r\n<>]/g, '').replace(/\.[^.]+$/, '') || '图片'
        const md=fragment ? fragment.render(paths) : '![' + name + '](' + paths[0] + ')'
        if(fragment&&!md.trim()){pasteNotice(nothingToPaste);return}
        const mark=()=>{undo?.takePending?.(mode);undo?.addToUndoStack(current.vditor)}
        applyingUpload=true
        try{
          if(fragment&&!fragment.pure){
            const tail=trailingPicturePath(md,paths),finalBlock=blockPictureMarkdown(md)
            mark()
            if(mode!=='sv'){
              const insert=(md:string,paragraph:HTMLElement)=>(current as Vditor & {localInsertMarkdownBlock(md:string,p:HTMLElement):boolean}).localInsertMarkdownBlock(md,paragraph)
              const plan=planMarkdownParagraphPaste(pane,md,undefined,false,insert)
              if(plan.kind==='mutation'&&plan.command==='paragraph.pasteBlock'){
                const done=executeClipboardMutation(plan.plan)
                if(done.kind==='stale')throw new Error('选区已变化，未插入图文。')
                if(!done.value){if(finalBlock)throw new Error('图文在此处不能无损转换，原文未修改。');current.insertMD(md)}
              }else if(finalBlock){
                const render=(text:string)=>currentMode==='ir'?current.vditor.lute.Md2VditorIRDOM(text):current.vditor.lute.Md2VditorDOM(text)
                const commit=(nodes:HTMLElement[])=>(current as Vditor & {localCommitBlockPaste(ns:HTMLElement[]):void}).localCommitBlockPaste(nodes)
                if(!insertBlockPicturesAtRange(pane,md,render,commit))throw new Error('图文不能完整插入此选区，原文未修改。')
              }else current.insertMD(md)
              if(tail)landBelowTrailingImage(pane,tail)
            }else if(finalBlock||tail){
              insertSeparatedSourcePictures(pane as HTMLTextAreaElement,md,!!tail,s=>current.insertMD(s))
            }else current.insertMD(md)
            mark()
          }else if(mode==='sv'){
            if(!insertImageSource(pane as HTMLTextAreaElement,md,value=>current.insertMD(value)))current.insertMD(md)
          }else if(insertImageBlocks(pane,md,value=>mode==='ir'?current.vditor.lute.Md2VditorIRDOM(value):current.vditor.lute.Md2VditorDOM(value),mark)){
            // The existing DOM-only render adapter refreshes outline, previews
            // and toolbar without another history/input event.
            ;(current as Vditor & {localCommitHeadingChange():void}).localCommitHeadingChange()
            mark()
          }else current.insertMD(md)
          flush()
        }finally{applyingUpload=false}
        if(fragment){
          const warning=[fragment.notice,paths.includes('')?'有图片未能保存，已跳过。':''].filter(Boolean).join('')
          if(warning)pasteNotice(warning)
        }
      }
    } catch (e) { if(pasted){if(start===epoch)pasteNotice(e instanceof Error?e.message:'粘贴未完成，请重试。')}else report(e) }
  }
  uploadQueue=uploadQueue.then(run,run)
  return uploadQueue.then(()=>null)
}


// Supply only artwork; Vditor merges options by command name, preserving its
// built-in key bindings, prefixes, suffixes and native event handlers.
const editorToolbarGlyphs:Readonly<Partial<Record<string,SelectionIcon>>>={
  bold:'bold',italic:'italic',strike:'strike',link:'link','inline-code':'inline-code',
  list:'bullet','ordered-list':'ordered',check:'task','lmd-fold':'fold',quote:'quote',
  code:'fence',table:'table',
}
function mount(state: State,replay?:{plan:HistoryPlan;mode:Mode},forceAuthority=false) {
  const nextAuthority=historyAuthorityFrom(state.history),domainChanged=nextAuthority?.domain!==historyAuthority?.domain
  if(historyReplay&&domainChanged&&state.value!==undefined){
    // Revocation/external generation is authoritative even during replay.
    const old=clearHistoryRequest();if(old)historyShadow.abortReplay(old.plan)
    latestState=undefined
  }
  if (composing || loading) {
    // State messages omit value when only mode or permissions changed. Keep
    // the most recent explicit document value until the queued state applies.
    latestState = { ...state, value: state.value ?? latestState?.value }
    return
  }
  // Only retain validated display descriptors for this existing pane. The
  // history/command permission remains false throughout the conditional GET.
  const wasRoutine=outlineDuringRoutineCheck
  outlineDuringRoutineCheck=state.outlineDuringRoutineCheck===true&&!state.readOnly&&!navigationHold&&
    nextAuthority?.editable===false&&!domainChanged&&!forceAuthority&&!replay&&state.mode===mode&&!!editor&&
    (state.value===undefined||state.value===source)
  const nextReadOnly=state.readOnly||!!navigationHold
  hostReadOnly=state.readOnly
  if (!forceAuthority&&!domainChanged&&!replay&&editor && state.mode === mode && (state.value === undefined || state.value === source)) {
    const permissionChanged=historyAuthority?.editable!==nextAuthority?.editable||readOnly!==nextReadOnly
    historyAuthority=nextAuthority
    if(nextAuthority)historyRequestId=Math.max(historyRequestId,nextAuthority.requestFloor)
    const conversionChanged=allowMarkdownConversion!==(state.allowMarkdownConversion===true)
    allowMarkdownConversion=state.allowMarkdownConversion===true
    if(conversionChanged||readOnly!==nextReadOnly)selectionContext.invalidate()
    else if(outlineDuringRoutineCheck){if(!wasRoutine)selectionContext.suspendRoutine()}
    else if(wasRoutine){
      // Routine -> nonroutine can leave editable false on both messages.
      // It is a hard boundary, not a continued routine suspension.
      if(nextAuthority?.editable===true)selectionContext.resumeRoutine()
      else selectionContext.invalidate()
    }else if(permissionChanged)selectionContext.invalidate()
    if (readOnly !== nextReadOnly) { readOnly = nextReadOnly; permissions() }
    if(permissionChanged||wasRoutine!==outlineDuringRoutineCheck){refreshHistory();blockControls.sync()}
    return
  }
  // A remount, source replacement or ownership change invalidates even
  // a suspended palette before any new editor projection is installed.
  selectionContext.invalidate()
  // This is the exact, checkpointed change the gallery proposed. Do not
  // destroy the native undo stack for it. Arbitrary host updates (disk,
  // lease, conflict, etc.) remain hard history boundaries.
  const image=state.imageReference
  const imageCommand=!!image&&!forceAuthority&&!domainChanged&&!replay&&state.mode===mode&&
    !state.readOnly&&nextAuthority?.editable===true&&image.domain===nextAuthority.domain&&image.seq===nextAuthority.seq&&
    image.before===source&&image.next===state.value&&image.before!==image.next
  if(imageCommand&&image&&editor&&historyEditable()){
    const current=editor,v=current.vditor
    // A complex document might be displayable only through a lossy rich
    // projection. In that case keep the host's *exact* source and remount
    // normally; never make an unproved conversion into an undo step.
    const exactView=(value:string)=>text()===value&&(headingAliases.get(value)??(openingConversion?.normalized===value?openingConversion.original:value))===value
    if(exactView(source)&&!ambiguousTableEdit&&!emptyTaskProofFailed&&!emptyTaskSerializationUnsafe){
      const undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean}
      undo.takePending?.(mode);undo.addToUndoStack(v)
      current.setValue(image.next,false)
      if(exactView(image.next)&&!ambiguousTableEdit&&!emptyTaskProofFailed&&!emptyTaskSerializationUnsafe){
        tableColumns.newText();adoptSource(image.next);historyAuthority=nextAuthority;allowMarkdownConversion=state.allowMarkdownConversion===true
        historyRequestId=Math.max(historyRequestId,nextAuthority!.requestFloor)
        undo.takePending?.(mode);undo.addToUndoStack(v)
        historyFlush();refreshHistory();return
      }
    }
  }
  const continuation=!forceAuthority&&!domainChanged&&(state.value===undefined||state.value===source)
  if (continuation) {
    flush()
    if(editor&&!blocked&&!readOnly&&!reading&&!composing){
      const v=editor.vditor
      const undo=v.undo as typeof v.undo & {takePending?:(mode:string)=>boolean;addToUndoStack:(owner:typeof v,origin?:'pending')=>void}
      if(undo?.takePending?.(mode))undo.addToUndoStack(v,'pending')
    }
  }
  blockControls.reset()
  // Accept a host-command history receipt only for this exact source,
  // same authority and sequence; arbitrary external content is still a
  // barrier. Checkpoint settled editor input before the host computed TOC.
  const toc=state.toc
  let tocBefore:{source:string;sourceRevision:number;mode:Mode;epoch:number}|undefined
  let tocSelection:HistorySelection|undefined
  if(toc&&!forceAuthority&&!domainChanged&&!replay&&state.mode==='sv'&&editor&&historyEditable()&&
      state.value===toc.next&&toc.before===source&&toc.domain===historyAuthority?.domain&&
      toc.seq===nextAuthority?.seq&&nextAuthority?.editable===true&&toc.next!==toc.before){
    const v=editor.vditor,undo=v.undo as typeof v.undo & {takePending?:(m:string)=>boolean;addToUndoStack:(owner:typeof v,origin?:'pending')=>void}
    if(undo.takePending?.(mode))undo.addToUndoStack(v,'pending')
    historyShadow.flush(historySource(),historySelection)
    tocBefore=historySource();tocSelection=historySelection()
  }
  const wasSource=source
  const existing = editor?.vditor[mode]!.element
  const ratio = existing ? existing.scrollTop / Math.max(existing.scrollHeight - existing.clientHeight, 1) : 0
  loading = true
  clearPasteNotice()
  const localEpoch = ++epoch
  if(state.value!==undefined && state.value!==source)folds.reset()
  commandAstCache.invalidate();currentBlockModels.invalidate()
  adoptSource(continuation?source:state.value ?? source)
  historyAuthority=nextAuthority
  historyRequestId=domainChanged?nextAuthority?.requestFloor??0:Math.max(historyRequestId,nextAuthority?.requestFloor??0)
  allowMarkdownConversion=state.allowMarkdownConversion===true
  if(forceAuthority||domainChanged||(!continuation&&!replay&&!tocBefore))tableColumns.clearHistory()
  else if(tocBefore)tableColumns.newText()
  if(replay&&!domainChanged&&historyShadow.commitReplay(replay.plan,historySource())){}
  else if(tocBefore&&tocSelection&&historyShadow.recordHostToc(tocBefore,{...historySource(),mode:'sv'},tocSelection)){}
  else if(forceAuthority||domainChanged||wasSource!==source||!historyShadow.state())historyShadow.seed(historyAuthority?.domain,historySource())
  else historyShadow.segment(historySource())
  if(!headingBaseline)headingBaseline={rev:'',text:source}
  headingAliases.clear()
  headingBaselineCache.baseline=undefined
  openingConversion = undefined
  openingReferenceGap=undefined;referenceGapFailed=false
  openingConversionGuard=undefined
  emptyTaskProofFailed=false;emptyTaskSerializationUnsafe=false
  mode = state.mode
  document.documentElement.dataset.mode=mode
  readOnly = nextReadOnly
  waitingForPreview = mode === 'sv' || reading
  pendingPreviewAnchor = undefined
  presentation.resetHeadings()
  editor?.destroy()
  editor = new Vditor('editor', {
    mode, value: source, lang: 'zh_CN', i18n: window.VditorI18n, height: '100%', width: '100%', cache:{enable:false},
    cdn:'/offline', undoDelay: 90, placeholder:'开始编辑…',
    toolbar: ['undo','redo','|','headings','bold','italic','strike','|','list','ordered-list','check',{...foldTool,click:()=>{if(selectionContext.routeStructural('fold'))return;if(editor && !blocked && !readOnly && !reading && !composing)folds.insert(editor,text,markup=>{
      const v=editor!.vditor.lute
      return preserveFold(mode==='ir'?v.VditorIRDOM2Md(markup):v.VditorDOM2Md(markup))
    },flush)}},'quote',
      '|','inline-code','code','link','upload','table','line'].map(item=>{
      const name=typeof item==='string'?item:item.name,glyph=editorToolbarGlyphs[name]
      return glyph?{...(typeof item==='string'?{name}:item),icon:selectionIcon(glyph).outerHTML}:item
    }),
    toolbarConfig: {pin:true}, resize:{enable:false}, upload:{handler: files => upload(Array.from(files)), accept:'image/png,image/jpeg,image/gif,image/webp'},
    preview:{maxWidth:850, mode:'both', delay:130, actions:[], hljs:{enable:true},
      // Restoring the textarea can fire scroll before the first preview has any
      // height. Once the preview exists, reuse Vditor’s normal scroll mapping.
      parse: preview => {
        if (localEpoch !== epoch || !waitingForPreview) return
        waitingForPreview = false
        if (pendingPreviewAnchor) {
          const jump = pendingPreviewAnchor
          pendingPreviewAnchor = undefined
          navigate(jump)
          return
        }
        requestAnimationFrame(() => {
          const sv = editor?.vditor.sv?.element
          if (localEpoch === epoch && anchorJumpEpoch !== localEpoch && mode === 'sv' && !reading &&
              sv?.isConnected && sv.scrollTop > 0 && preview.isConnected && !preview.scrollTop)
            sv.dispatchEvent(new Event('scroll'))
        })
      },
      markdown:{sanitize:true}, render:{media:{enable:false}}},
    after: () => {
      if (!editor || localEpoch !== epoch) return
      try {
        // Mount is synchronous here: one snapshot suffices for the table,
        // fold, and source-protection checks; don't parse the same rich DOM three times.
        const initial=mode==='sv'?source:editor.getValue()
        ambiguousTableEdit=false
        tableLayout=mode==='sv'?undefined:rememberTables(source,initial,tableNodes(),mode==='ir')
        const serialized=mode==='sv'?source:restoreFormatting(initial)
        foldLayout=foldSpacing(source,serialized)
        const normalized=mode==='sv'?source:preserveFold(initial)
        if(mode!=='sv'&&(emptyTaskProofFailed||emptyTaskSerializationUnsafe))protectEmptyTasks()
        else if(state.allowMarkdownConversion===true && !ambiguousTableEdit && normalized!==source){
          openingConversion={original:source,normalized}
          // Keep the old opt-in conversion behavior for all other aliases.
          // Only this exact singleton reference-def projection can recover
          // its original bytes while allowing the existing native path.
          if(mode==='wysiwyg'){
            const lute=editor.vditor.lute,proof=proveReferenceGap(source,normalized,sourceRevision,md=>lute.RenderJSON(md))
            if(proof&&lute.Md2HTML(source)===lute.Md2HTML(normalized)){
              openingReferenceGap={proof}
              if(!liveReferenceGap())openingReferenceGap=undefined
            }
          }
          blocked=false
          guard.replaceChildren()
        }else{
          compareConversion(source,normalized)
          if(blocked&&!ambiguousTableEdit&&!emptyTaskProofFailed&&!emptyTaskSerializationUnsafe)
            openingConversionGuard={epoch,revision:sourceRevision}
        }
        permissions()
        const current = editor.vditor[mode]!.element
        current.scrollTop = ratio * Math.max(0, current.scrollHeight - current.clientHeight)
        loading = false
        if(reading)syncReader()
        presentation.ready();blockControls.sync()
        nativePopovers.decorate()
        if(image&&state.value===image.next&&!forceAuthority&&!domainChanged&&!replay)editor.tip('图片引用已应用。当前文档无法无损记录这一步的撤销；请在分屏中核对后保存。',5200)
        nativePopovers.updateHeadingOptions(headingActionsShown,headingActionsBusy||blocked||readOnly||reading||composing)
        if(replay&&replay.mode===mode&&!latestState&&historyEditable()){
          if(!restoreSelectionWitness(mode,current,source,replay.plan.selection,allowMarkdownConversion)){
            historyShadow.barrier(historySource(),'unprovedMountedSelection')
            editor.tip('\u5df2\u5e94\u7528\u5386\u53f2\uff0c\u65e0\u6cd5\u786e\u8ba4\u5149\u6807\u4f4d\u7f6e\u3002',3600)
          }
        }
        refreshHistory()
        channel.postMessage({type:'ready'})
        if (latestState) { const next = latestState; latestState = undefined; mount(next) }
        deliverEditorJump()
      } catch (e) { report(e); channel.postMessage({type:'failed'}) }
    },
    // Vditor computes this from its current DOM immediately before calling us.
    // Normalize the snapshot without converting that DOM a second time. Keep
    // explicit save/blur/IME and raw input flushes reading the current editor.
    input: serialized => { if (localEpoch === epoch) flush(serialized) }
  })
}

function handleHistoryReceipt(data:HistoryReplayReceipt){
  const active=historyReplay,authority=historyAuthorityFrom(data)
  if(!active||!authority||data.requestId!==active.requestId||typeof data.accepted!=='boolean'||typeof data.text!=='string'||active.syncing&&data.reason!=='sync')return
  // An impossible/older receipt is not a new authority. Wait for the
  // explicit sync response instead of guessing whether the host applied it.
  if((authority.domain===active.domain&&authority.requestFloor<active.requestId)||
     (authority.domain===historyAuthority?.domain&&authority.seq<historyAuthority.seq)||
     data.accepted&&(authority.domain!==active.domain||data.text!==active.plan.source)){
    if(!active.syncing){active.syncing=true;clearTimeout(active.timer);channel.postMessage({type:'historySync',domain:active.domain,requestId:active.requestId})}
    return
  }
  const old=clearHistoryRequest()!
  const queued=latestState;latestState=undefined
  const valid=old.epoch===epoch&&old.mode===mode&&old.prior===source&&historyAuthority?.domain===old.domain
  const nextMode=queued?.mode??mode,nextReadOnly=queued?.readOnly??readOnly
  const accepted=valid&&data.accepted&&authority.domain===old.domain&&data.text===old.plan.source
  // Apply only the current authoritative receipt, never re-send it as an
  // ordinary source change. A stale/unknown acceptance resets the ledger.
  const target:State={mode:nextMode,readOnly:nextReadOnly,allowMarkdownConversion:queued?.allowMarkdownConversion??allowMarkdownConversion,value:data.text,history:authority}
  if(accepted){mount(target,{plan:old.plan,mode:old.mode});return}
  historyShadow.abortReplay(old.plan)
  const reset=!valid||authority.domain!==old.domain||data.text!==source||data.reason==='sync'
  permissions();mount(target,undefined,reset);refreshHistory()
  if(!reset&&data.reason==='not-editable')editor?.tip('\u6587\u6863\u5f53\u524d\u72b6\u6001\u4e0d\u5141\u8bb8\u8de8\u6a21\u5f0f\u5386\u53f2\uff0c\u8bf7\u7a0d\u540e\u518d\u8bd5\u3002',3200)
}
const navigate=writing(root,data=>channel?.postMessage(data),
  ()=>!!editor&&!readOnly&&!blocked&&!reading&&!loading&&!composing,
  content=>{editor?.insertMD(content);flush()},()=>source,
  value=>mode==='ir'?editor?.vditor.lute.Md2VditorIRDOM(value):editor?.vditor.lute.Md2VditorDOM(value),blockControls.actions)
function handleEditorJump(data:Parameters<typeof navigate>[0]){
  if(loading||composing){pendingEditorJump=data;return}
  anchorJumpEpoch = data.anchor ? epoch : -1
  pendingPreviewAnchor = undefined
  if(data.anchor&&waitingForPreview&&(mode==='sv'||reading)&&source.trim()){pendingPreviewAnchor=data;return}
  navigate(data)
}
function deliverEditorJump(){
  if(loading||composing||!pendingEditorJump)return
  const data=pendingEditorJump;pendingEditorJump=undefined;handleEditorJump(data)
}

window.addEventListener('message', e => {
  if (channel || e.source !== parent || e.origin !== location.origin || e.data?.type !== 'connect' || !e.ports[0]) return
  channel = e.ports[0]
  channel.onmessage = ({data}) => {
    if(tableColumns.message(data))return
    if(data.type==='enableImageCopy'){imageCopyEnabled=true}
    else if(data.type==='writing'){
      root.classList.toggle('highlight-line',data.highlight)
      root.dataset.imageAlign=data.align
    }
    else if(data.type==='position'||data.type==='jump'){
      if(data.type==='jump')handleEditorJump(data)
      else if(!pendingEditorJump)navigate(data)
    }
    else if(data.type==='restoreTakeoverFocus' && readOnly && Number.isFinite(data.until))presentation.restoreTakeoverFocus(data.until)
    else if(data.type==='cancelTakeoverFocus')presentation.cancelTakeoverFocus()
    else if(data.type==='contextWatch')watchContextPointer(data.id)
    else if(data.type==='headingBaseline'){
      if(typeof data.rev==='string'&&typeof data.text==='string'){
        if(headingBaseline?.rev!==data.rev||headingBaseline?.text!==data.text)headingBaselineCache.baseline=undefined
        headingBaseline={rev:data.rev,text:data.text}
      }
    }else if(data.type==='selectionToolbar'){
      selectionContext.setEnabled(data.enabled!==false)
    }else if(data.type==='autoContextPanel'){
      nativePopovers.setAutomatic(data.enabled!==false)
    }else if(data.type==='blockOptions'){
      blockControls.setEnabled(data.enabled===true)
    }else if(data.type==='headingOptions'){
      headingActionsShown=data.show!==false;headingActionsBusy=!!data.busy
      nativePopovers.updateHeadingOptions(headingActionsShown,headingActionsBusy||blocked||readOnly||reading||loading||composing)
    }
    else if(data.type==='historyReceipt')handleHistoryReceipt(data)
    else if (data.type === 'state') {
      try { mount(data) } catch (e) { report(e); channel.postMessage({type:'failed'}) }
    } else if(data.type==='releaseEditorHold'){
      if(navigationHold&&data.token===navigationHold.token){
        navigationHold=undefined
        readOnly=hostReadOnly
        if(!loading){permissions();refreshHistory()}
      }
    } else if (data.type==='checkpoint'&&typeof data.id==='string') {
      // Host has a native modal open. Serialize any final input or code
      // property edit before acknowledging, on the same ordered port.
      try{
        if(!loading&&!blocked&&!composing&&editor&&!readOnly){commitCodeLanguageDraft();flush()}
        const protectedImageProposal=blocked&&!readOnly&&!reading&&typeof data.imageReferenceBase==='string'&&
          data.imageReferenceBase===source&&openingConversionGuard?.epoch===epoch&&
          openingConversionGuard.revision===sourceRevision
        const hold=data.hold
        if(hold!==undefined){
          const exactOpeningGuard=blocked&&typeof hold.source==='string'&&hold.source===source&&
            openingConversionGuard?.epoch===epoch&&openingConversionGuard.revision===sourceRevision
          // Initial protected projections are unchanged source; a later
          // ambiguous edit is never safe to silently leave. Read-only views
          // must still identify the exact host source.
          const valid=!!editor&&!loading&&!composing&&!historyReplay&&!navigationHold&&
            typeof hold.token==='string'&&hold.token.length>0&&hold.token.length<=128&&
            (hold.kind==='transition'||hold.kind==='save')&&hold.domain===historyAuthority?.domain&&
            (!blocked||exactOpeningGuard)&&(!readOnly||hold.source===source)
          if(valid){
            navigationHold={token:hold.token,domain:hold.domain}
            readOnly=true
            try{permissions()}catch(error){navigationHold=undefined;readOnly=hostReadOnly;throw error}
          }
          channel.postMessage({type:'checkpoint',id:data.id,ok:valid})
        }else channel.postMessage({type:'checkpoint',id:data.id,ok:!!editor&&!loading&&!composing&&(!blocked||protectedImageProposal)})
      }catch(error){report(error);channel.postMessage({type:'checkpoint',id:data.id,ok:false})}
    } else if (data.type === 'appearance') {
      if(data.widthOnly===true){presentation.setWidthPercent(data.documentWidthPercent);return}
      if(data.documentDensityOnly===true){presentation.setDocumentDensity(data.documentDensity);return}
      const changed=reading!==!!data.reading
      reading=!!data.reading
      presentation.apply(data)
      refreshCodeColors()
      if(changed){selectionContext.invalidate();syncReader();refreshHistory();blockControls.sync()}
    } else if (data.type === 'reply') {
      const item = pending.get(data.id)
      pending.delete(data.id)
      if (data.error) item?.reject(Object.assign(new Error(data.error),{skipImage:data.skipImage===true}))
      else item?.resolve(data.result)
    }
  }
  channel.postMessage({type:'hello',challenge:e.data.challenge})
})
window.addEventListener('unhandledrejection', event => {
  if (!channel) return
  report(event.reason)
  if (loading) channel.postMessage({type:'failed'})
})
window.addEventListener('keydown', e => {
  if(e.target instanceof Element&&e.target.closest('.lmd-paste-pictures')){
    if(isSaveShortcut(e)){e.preventDefault();e.stopImmediatePropagation()}
    return
  }
  if(e.isTrusted&&historyEditable()&&historyShadow.hasPendingListTab())flush()
  if(e.isTrusted&&!e.isComposing&&e.keyCode!==229&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&['Enter','Backspace','Delete','Tab'].includes(e.key))captureHistory(e.target)
  if (isSaveShortcut(e)) {
    e.preventDefault()
    e.stopImmediatePropagation()
    if (!composing && !e.isComposing && e.keyCode !== 229 && !loading && !readOnly && !blocked) {
      commitCodeLanguageDraft();flush()
      if(!blocked)channel.postMessage({type:'save'})
    }
  }
}, true)
window.addEventListener('compositionstart', e => {
  compositionTarget=e.target
  compositionEpoch++
  if (composing) return
  composing = true
  channel.postMessage({type:'composing',active:true})
}, true)
window.addEventListener('compositionend', () => {
  compositionTarget=null
  if (!composing) return
  const ended = compositionEpoch
  setTimeout(() => {
    // Allow the final input event to settle. A newer composition must not
    // be unpaused by the older composition's scheduled completion.
    if (compositionEpoch !== ended) return
    composing = false
    flush()
    channel.postMessage({type:'composing',active:false})
    if (latestState) { const next = latestState; latestState = undefined; mount(next) }
    deliverEditorJump()
  }, 0)
}, true)
let pendingHeadingSplit:(()=>void)|undefined
function captureHeadingSplit(target:EventTarget|null) {
  if(composing||readOnly||blocked||reading||loading||mode==='sv')return
  const pane=editor?.vditor[mode]?.element
  if(pane&&target===pane)return watchHeadingSplit(pane,mode==='ir')
}
window.addEventListener('keydown',e=>{
  pendingHeadingSplit=undefined
  // Vditor's first-undo caret bookmark splits a Text node and can temporarily
  // turn a collapsed caret into an empty non-collapsed Range before beforeinput.
  if(e.key!=='Enter'||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.isComposing||e.keyCode===229)return
  if(!composing&&!readOnly&&!blocked&&!reading&&!loading&&mode!=='sv'&&editor&&e.cancelable){
    const v=editor.vditor,pane=v[mode]?.element
    if(pane&&e.target===pane){
      const exit=formattedHeadingExit(pane,mode==='ir')
      if(exit){
        e.preventDefault();e.stopImmediatePropagation()
        const undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean}
        runFormattedHeadingExit(exit,()=>{
          if(undo.takePending?.(mode))undo.addToUndoStack(v)
        },()=>{
          ;(editor as Vditor & {localCommitHeadingChange():void}).localCommitHeadingChange()
          undo.addToUndoStack(v);flush()
        });return
      }
    }
  }
  pendingHeadingSplit=captureHeadingSplit(e.target)
},true)
window.addEventListener('keyup',()=>{pendingHeadingSplit=undefined},true)
let nativeQuoteTarget:EventTarget|null=null
let nativeTaskClear:{witness:EmptyTaskClearWitness;owner:Vditor;epoch:number}|undefined
window.addEventListener('beforeinput',e=>{
  if(e.isTrusted&&!e.isComposing&&(e.inputType.startsWith('insert')||e.inputType.startsWith('delete')))captureHistory(e.target)
  nativeTaskClear=undefined
  // Chromium can dispatch trusted insertParagraph/insertLineBreak with
  // isComposing=false after a composing Enter key, before compositionend.
  // Keep the IME key and candidate text native, but refuse that premature
  // structural edit in its exact active rich pane (never a toolbar field).
  if(compositionTarget&&e.target===compositionTarget&&mode!=='sv'&&e.cancelable&&
      (e.inputType==='insertParagraph'||e.inputType==='insertLineBreak')){
    const pane=editor?.vditor[mode]?.element
    if(pane?.isContentEditable&&e.target===pane){
      nativeQuoteTarget=null;pendingHeadingSplit=undefined
      e.preventDefault();e.stopImmediatePropagation();return
    }
  }
  if(!composing&&!blocked&&!readOnly&&!reading&&!loading&&editor&&mode!=='sv'){
    const pane=editor.vditor[mode]?.element
    const witness=pane&&captureEmptyTaskClear(pane,e)
    if(witness){
      nativeTaskClear={witness,owner:editor,epoch}
      // Preserve a pending *previous* typing group for a complete native
      // selection without disturbing the browser's static deletion range.
      // Vditor's rich history captures non-collapsed caret marks on clones.
      const undo=editor.vditor.undo as typeof editor.vditor.undo & {takePending?:(name:string)=>boolean}
      if(!getSelection()?.isCollapsed&&undo.takePending?.(mode))undo.addToUndoStack(editor.vditor)
    }
  }
  // execCommand('insertText') in the clipboard adapter also emits 'input';
  // only arm for a native typing intention, never for paste/drop.
  nativeQuoteTarget=e.inputType==='insertText'&&e.data==='>'&&!e.isComposing?e.target:null
  if(e.inputType!=='insertParagraph'||e.isComposing)pendingHeadingSplit=undefined
  else pendingHeadingSplit??=captureHeadingSplit(e.target)
},true)
window.addEventListener('input', e => {
  const cleared=nativeTaskClear;nativeTaskClear=undefined
  if(cleared&&e instanceof InputEvent&&e.isTrusted&&!e.isComposing&&e.target===cleared.witness.pane&&e.inputType===cleared.witness.inputType&&nativeTaskIsCleared(cleared.witness)){
    queueMicrotask(()=>{
      if(editor!==cleared.owner||epoch!==cleared.epoch||blocked||readOnly||reading||loading||composing||mode==='sv'||
         editor.vditor[mode]?.element!==cleared.witness.pane||!nativeTaskIsCleared(cleared.witness))return
      // The ordinary spin replaces that LI and owns its own history; only a
      // retained native checkbox reached the whitespace fast path. Consume
      // a scheduled native snapshot if any, and record the change once.
      const undo=editor.vditor.undo as typeof editor.vditor.undo & {takePending?:(name:string)=>boolean}
      undo.takePending?.(mode);undo.addToUndoStack(editor.vditor)
    })
  }
  const quoteTarget=nativeQuoteTarget;nativeQuoteTarget=null
  if(quoteTarget && quoteTarget===e.target && e instanceof InputEvent && e.inputType==='insertText' && e.data==='>' && !e.isComposing &&
    !composing && !readOnly && !blocked && !reading && !loading && mode!=='sv'){
    const pane=editor?.vditor[mode]?.element
    if(pane && e.target===pane)protectListQuote(pane)
  }
  const finish=pendingHeadingSplit
  pendingHeadingSplit=undefined
  if(e instanceof InputEvent && e.inputType==='insertParagraph' && !e.isComposing)finish?.()
  queueMicrotask(flush)
}, true)
window.addEventListener('blur', () => flush())
window.addEventListener('click', e => {
  if (e.target instanceof Element && e.target.closest('a')) {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
}, true)
bindFenceClick(root,()=>!!editor&&!readOnly&&!blocked&&!reading&&!loading&&!composing)
bindStandaloneImageSelection(()=>mode==='wysiwyg'&&!readOnly&&!blocked&&!reading&&!loading&&!composing?editor?.vditor.wysiwyg?.element:undefined,
  mutate=>{
    if(!editor)return
    const current=editor,v=current.vditor
    const undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean}
    if(undo?.takePending?.(mode))undo.addToUndoStack(v)
    mutate()
    // Use the same DOM-only adapter as image insertion; no native input
    // event or reparsing can split an unrelated multiline paragraph.
    v.wysiwyg!.popover.style.display='none'
    ;(current as Vditor & {localCommitHeadingChange():void}).localCommitHeadingChange()
    undo?.addToUndoStack(v);flush()
  })
bindRenderedImageCopy(root,()=>imageCopyEnabled&&!loading&&!composing,url=>copyImages.get(url),data=>channel.postMessage(data))
for(const name of ['copy','cut'] as const)root.addEventListener(name,e=>{
  const pane=mode==='wysiwyg'||mode==='ir'?editor?.vditor[mode]?.element:undefined
  if(pane && e.target instanceof Node && pane.contains(e.target))markCopiedListQuote(e,pane)
},true)
const paneForDrop=()=>mode==='wysiwyg'?editor?.vditor.wysiwyg?.element:mode==='ir'?editor?.vditor.ir?.element:undefined
function tocBoundary(e:Event,backwards:boolean){
  const pane=mode==='wysiwyg'&&!readOnly&&!blocked&&!reading&&!loading&&!composing&&editor?.vditor.wysiwyg?.element
  if(pane&&e.cancelable&&e.target instanceof Node&&pane.contains(e.target)&&crossTocBoundary(pane,backwards)){
    e.preventDefault();e.stopImmediatePropagation();return true
  }
  return false
}
window.addEventListener('keydown',e=>{
  if(!e.isComposing&&e.keyCode!==229&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey&&
     (e.key==='Backspace'||e.key==='Delete'||e.key==='ArrowLeft'||e.key==='ArrowRight'))
    tocBoundary(e,e.key==='Backspace'||e.key==='ArrowLeft')
},true)

// Native editing across a painted fence boundary can discard unselected
// source lines. Stop before input/upload/serialization, never after writing.
function rejectMixedFenceEdit(e:Event, silent=false) {
  if(!editor||readOnly||reading||blocked||loading||!e.cancelable||
     (e.target instanceof Element&&e.target.closest('input,textarea')))return false
  const pane=paneForDrop()
  if(!pane||!(e.target instanceof Node)||!pane.contains(e.target)||!mixedFenceSelection(pane))return false
  e.preventDefault();e.stopImmediatePropagation()
  if(!silent)editor.tip('未修改原文：选区跨越代码块边界，请切到分屏预览编辑原文。',4500)
  return true
}
window.addEventListener('cut',rejectMixedFenceEdit,true)
// Some structural keys are handled in Vditor keydown before the browser
// can emit beforeinput. The corresponding keyup can reopen the source PRE.
for(const type of ['keydown','keyup'] as const)window.addEventListener(type,e=>{
  if(e.isComposing||e.keyCode===229)return
  const deletion=e.key==='Backspace'||e.key==='Delete'
  const structural=(e.key==='Enter'||e.key==='Tab')&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!composing
  if(!deletion&&!structural)return
  if(rejectMixedFenceEdit(e,type==='keyup')||!deletion||type!=='keydown'||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||
    composing||loading||reading||blocked||readOnly||!editor||!e.cancelable)return
  const pane=paneForDrop()
  if(!pane||!(e.target instanceof Node)||!pane.contains(e.target))return
  const v=editor.vditor
  const undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean}
  const mark=()=>{undo?.takePending?.(mode);undo?.addToUndoStack(v)}
  const decision=planMergeBeforeSoftLines(pane,e.key==='Backspace',html=>mode==='ir'?v.lute.VditorIRDOM2Md(html):v.lute.VditorDOM2Md(html))
  if(decision.kind==='mutation'){
    e.preventDefault();e.stopImmediatePropagation()
    if(executeParagraphJoin(decision.plan,mark)){mark();flush()}
  }
},true)
function handleCrossFormatting(e:Event,command:string){
  if(!editor)return false
  const markCommand=command==='bold'||command==='italic'||command==='strike'
  if((markCommand||command==='link'||command==='inline-code')&&selectionContext.routeMark(command,e))return true
  if(blocked||readOnly||reading||loading||composing||!e.cancelable)return false
  const current=editor,v=current.vditor
  const undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean}
  const mark=()=>{undo.takePending?.(mode);undo.addToUndoStack(v)}
  const render=(md:string)=>v.lute.RenderJSON(md)
  if(mode==='sv'){
    const area=v.sv!.element
    const plan=planSourceCrossInline(area,command,render)
    if(plan===undefined)return false
    e.preventDefault();e.stopImmediatePropagation()
    if(!plan){current.tip('无法安全格式化跨结构选区，已保留原文。请分段操作。',3500);return true}
    captureHistory(area);mark();current.setValue(plan.next,false)
    area.focus({preventScroll:true});area.setSelectionRange(plan.start,plan.end,plan.direction)
    mark();flush();return true
  }
  const pane=v[mode]!.element
  if(trimMarkSelection(pane,command)&&mode==='ir'){
    const s=document.getSelection()!,r=s.getRangeAt(0),tag=command==='bold'?'strong':command==='italic'?'em':'s'
    const active=r.startContainer.parentElement?.closest('span[data-type="'+tag+'"]')
    // Vditor chooses IR add/remove from a deferred toolbar highlight. Sync
    // a whole selected mark before the native command; never remove a mark
    // just because some of its unselected letters share the same wrapper.
    if(!active||active.contains(r.endContainer)&&r.toString()===active.querySelector(':scope > '+tag)?.textContent)
      root.querySelector('button[data-type="'+command+'"]')?.classList.toggle('vditor-menu--current',!!active)
  }
  if(mode==='ir'&&['italic','bold','strike'].includes(command)&&document.getSelection()?.isCollapsed&&pendingIRInline(pane,command,s=>v.lute.Md2VditorIRDOM(s))){
    e.preventDefault();e.stopImmediatePropagation()
    const button=root.querySelector('button[data-type="'+command+'"]')
    button?.classList.toggle('vditor-menu--current',!!(document.getSelection()?.anchorNode?.parentElement?.closest('['+pendingFormatAttr+']')))
    flush();return true
  }
  const plan=planRichCross(pane,mode,command,s=>mode==='ir'?v.lute.Md2VditorIRDOM(s):v.lute.Md2VditorDOM(s),
    html=>mode==='ir'?v.lute.VditorIRDOM2Md(html):v.lute.VditorDOM2Md(html),render)
  if(plan===undefined)return false
  e.preventDefault();e.stopImmediatePropagation()
  if(!plan){current.tip('无法安全格式化跨结构选区，已保留原文。请分段操作。',3500);return true}
  captureHistory(pane)
  if(plan(mark)){(current as Vditor & {localCommitHeadingChange():void}).localCommitHeadingChange();mark();flush()}
  return true
}
window.addEventListener('keydown',e=>{
  // Vditor's existing ?L/?O bindings use Alt+L/O: use the exact same
  // noncollapsed range proof as the toolbar, not a second list algorithm.
  if(editor&&!e.isComposing&&e.keyCode!==229&&e.altKey&&!e.shiftKey&&!e.ctrlKey&&!e.metaKey&&
     (e.code==='KeyL'||e.code==='KeyO')&&e.target instanceof Node&&editor.vditor[mode]?.element.contains(e.target)&&
     selectionContext.routeStructural(e.code==='KeyL'?'bullet':'ordered',e))return
  if(e.isComposing||e.keyCode===229||e.altKey||e.shiftKey||(!e.ctrlKey&&!e.metaKey)||!editor)return
  const command=({b:'bold',i:'italic',d:'strike',k:'link',g:'inline-code'} as Record<string,string>)[e.key.toLowerCase()]
  if(command&&e.target instanceof Node&&editor.vditor[mode]?.element.contains(e.target))handleCrossFormatting(e,command)
},true)
for(const activation of (navigator.userAgent.includes('iPhone')?['touchstart']:['click']))window.addEventListener(activation,e=>{
  const button=e.target instanceof Element?e.target.closest('#editor .vditor-toolbar button[data-type]'):null
  const command=button?.getAttribute('data-type')
  if(command==='list'||command==='ordered-list'||command==='lmd-fold'){
   if(selectionContext.routeStructural(command==='list'?'bullet':command==='ordered-list'?'ordered':'fold',e))return
  }
  if(command&&['bold','italic','strike','quote','link','inline-code'].includes(command))handleCrossFormatting(e,command)
},true)
window.addEventListener('keydown',e=>{
  if(e.key!=='Enter'||!e.shiftKey||e.ctrlKey||e.metaKey||e.altKey||e.isComposing||e.keyCode===229||
      composing||readOnly||reading||blocked||loading||!editor||!e.cancelable)return
  const pane=paneForDrop()
  if(!pane||!(e.target instanceof Node)||!pane.contains(e.target))return
  const plan=planPlainHardBreak(pane)
  if(!plan)return
  const v=editor.vditor,undo=v.undo as typeof v.undo & {takePending?:(name:string)=>boolean}
  const mark=()=>{undo.takePending?.(mode);undo.addToUndoStack(v)}
  e.preventDefault();e.stopImmediatePropagation()
  if(plan(mark)){mark();flush()}
},true)
window.addEventListener('beforeinput',e=>{
  if(!e.isComposing&&(e.inputType==='deleteContentBackward'||e.inputType==='deleteContentForward')&&tocBoundary(e,e.inputType==='deleteContentBackward'))return
  if(e.inputType.startsWith('insert')||e.inputType.startsWith('delete'))rejectMixedFenceEdit(e)
},true)
let localTextDrag=false
window.addEventListener('dragstart', e => {
  const pane=paneForDrop(), sel=document.getSelection()
  localTextDrag=!!(pane&&e.target instanceof Node&&pane.contains(e.target)&&sel&&!sel.isCollapsed&&
    sel.anchorNode&&pane.contains(sel.anchorNode)&&sel.focusNode&&pane.contains(sel.focusNode))
},true)
window.addEventListener('dragend',()=>{localTextDrag=false},true)
function pointRichDrop(e:DragEvent,pane:HTMLElement):boolean {
  // A drag caret is independent of the user's selection. Never paste a drop
  // into the most recent Selection (which can be in an unrelated paragraph).
  const target=e.target instanceof Element?e.target:e.target instanceof Node?e.target.parentElement:null
  if(!pane.isContentEditable||!target||!pane.contains(target)||
      target.closest('[contenteditable=false],button,input,textarea'))return false
  const doc=pane.ownerDocument
  let range=caretAtPoint(doc,e.clientX,e.clientY)
  if(!range||!pane.contains(range.startContainer))return false
  const here=range.startContainer instanceof Element?range.startContainer:range.startContainer.parentElement
  if(!here||here.closest('[contenteditable=false]'))return false
  const selection=doc.getSelection()
  if(!selection)return false
  const preview=target.closest('.vditor-wysiwyg__preview')
  if(preview){
    const hit=sourceFencePoint(preview,range)
    if(!hit)return false
    pane.focus({preventScroll:true});hit.pre.style.display='block';range=hit.range
  }else{
    if(here.closest('.vditor-wysiwyg__preview'))return false
    pane.focus({preventScroll:true})
  }
  range.collapse(true)
  selection.removeAllRanges();selection.addRange(range)
  return true
}

window.addEventListener('dragover', e => e.preventDefault(), true)
for (const name of ['paste', 'drop'] as const) {
  window.addEventListener(name, (e: ClipboardEvent | DragEvent) => {
    // A popover textbox owns its native paste. A retained editor Selection is
    // not the target when the focused link/language field is handling Ctrl+V.
    if(name==='drop'&&blockControls.drop(e as DragEvent))return
    nativeQuoteTarget=null
    const data = 'clipboardData' in e ? e.clipboardData : e.dataTransfer
    if (!data) return
    const drop='dataTransfer' in e
    const nativeField=e.target instanceof HTMLInputElement||e.target instanceof HTMLTextAreaElement
    if(nativeField&&!e.target.matches('textarea.vditor-sv')){
      // Never upload an image into a stale editor Selection behind a property
      // field. The text field owns paste; suppress file-drop navigation.
      if(drop&&data.files.length){e.preventDefault();e.stopImmediatePropagation()}
      return
    }
    // The split source is a native textarea: Chromium can place a text drop
    // at the real pointer and dispatch its ordinary input event itself.
    if(drop&&!data.files.length&&mode==='sv'&&nativeField&&e.target.matches('textarea.vditor-sv')&&
        !readOnly&&!reading&&!blocked&&!loading&&!composing)return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (!editor || readOnly || blocked || reading || loading) return
    // A real Ctrl+V can arrive before compositionend. The ordinary text/SV
    // fallback would move or duplicate the live candidate. Native popover
    // fields already own their paste above; scope this guard to the actual
    // current pane and its composition target, not the deferred flush lock.
    if(!drop&&compositionTarget instanceof Node&&e.target instanceof Node){
      const pane=editor.vditor[mode]?.element
      const candidate=compositionTarget instanceof Element?compositionTarget:compositionTarget.parentElement
      if(pane&&(mode==='sv'?compositionTarget===pane&&e.target===pane:
        pane.contains(compositionTarget)&&pane.contains(e.target)&&!candidate?.closest('input,textarea'))){
        editor.tip('请先完成输入法选词，再粘贴代码。',3200)
        return
      }
    }
    if(!drop && (rejectMixedFenceEdit(e)||folds.protectSelection(e)))return
    if(drop){
      if(composing)return
      const pane=paneForDrop()
      if(localTextDrag&&!data.files.length&&!e.ctrlKey&&!e.altKey){
        // A native move may remove its source after the drop; custom rich
        // serialization must not race that deletion or erase either range.
        localTextDrag=false
        if(e.dataTransfer)e.dataTransfer.dropEffect='none'
        editor.tip('未改动原文：请用剪切和粘贴移动选区，或按住 Ctrl 拖动复制。',3600)
        return
      }
      localTextDrag=false
      if(pane&&!pointRichDrop(e,pane)){
        editor.tip('未改动原文：请将内容拖到可编辑的文字上。',3000)
        return
      }
      if(!pane&&!(mode==='sv'&&nativeField&&e.target.matches('textarea.vditor-sv')))return
      if(e.dataTransfer&&!data.files.length)e.dataTransfer.dropEffect='copy'
    }
    if(drop&&data.files.length){invalidateUploadIntent();void upload(Array.from(data.files));return}
    const captured=drop?undefined:captureClipboard(data)
    const html=captured?.html??data.getData('text/html')
    const htmlText=captured&&!captured.plain&&!captured.markdown?clipboardHtmlText(html):undefined
    const content=captured?(captured.plain||captured.markdown||htmlText||captured.urls):data.getData('text/plain')
    const target=e.target
    const pasteText=(value=content)=>{
      const content=value
      if(!editor||readOnly||blocked||reading||loading)return
      if(!content){pasteNotice(nothingToPaste);return}
      invalidateUploadIntent()
      if(!drop&&e.isTrusted)captureHistory(target)
      // Clipboard intent only: capture once, after existing event/selection
      // protections and drop caret placement. Never reuse after a DOM edit.
      const richContext=mode==='wysiwyg'||mode==='ir'?resolveRichContext({mode,pane:editor.vditor[mode]!.element,
        target:target,guards:{readOnly,blocked,reading,loading,composing}}):undefined
      if(mode==='wysiwyg'||mode==='ir'){
        const decision=planCodeClipboardHazard(editor.vditor[mode]!.element,mode,content,richContext)
        if(decision.kind==='rejected'&&decisionConsumes(decision)){
          const hazard=decision.reason
          editor.tip(hazard==='cell-pipe'?'未更改原文：未转义的竖线会被当成表格分隔符，可能改变相邻单元格。请在分屏源码中用反斜线转义竖线。':hazard==='pipe'?'未更改原文：即时渲染会把这段代码里的竖线当成表格分隔符。请改用所见即所得粘贴，或在分屏源码中转义竖线。':'未更改原文：此模式会改变代码中的 HTML 实体字面值。请切到分屏预览再粘贴。',5000)
          return
        }
      }

      if (mode==='wysiwyg'||mode==='ir') {
        // compositionend ends the input session synchronously. The separate save/flush
        // guard stays set for one task; it must not reject a subsequent Ctrl+V.
        const codeCompositionActive=drop?composing:compositionTarget!==null
        const decision=mode==='ir'?planImmediateCodePaste(editor.vditor.ir!.element,content,codeCompositionActive,richContext):planRichCodePaste(editor.vditor.wysiwyg!.element,content,editor.vditor.lute,codeCompositionActive,richContext)
        if(decisionConsumes(decision)){
          if(decision.kind==='mutation'){
            if(executeClipboardMutation(decision.plan).kind==='completed')flush()
          }else if(decision.kind==='rejected'){
            const result=decision.reason
            editor.tip(result==='composing'?'请先完成输入法选词，再粘贴代码。':result==='literal'?'未更改原文：此模式无法原样保留这些字符或空格。请切到分屏预览后粘贴。':result==='cross-lines'?'未更改原文：多行粘贴的选区跨越了代码边界。请切到分屏预览后粘贴。':'未更改原文：这段代码含有此模式无法安全保留的 Markdown 标记。请切到分屏预览后粘贴。',5000)
          }
          return
        }
      }
      const table=(captured??data).types.includes('text/html') && /<table[\s>]/i.test(html) ? spreadsheet(content) : undefined
      // At a complete plain paragraph boundary, parse a multi-line pasted
      // Markdown/text block once rather than inserting every line via the
      // browser's rich input machinery. Keep clipboard HTML inert (spreadsheet
      // is already converted to escaped Markdown) and all code guards above.
      if(!composing && (mode==='wysiwyg'||mode==='ir') &&
         (table||/[\r\n]/.test(content)||singleExplicitEmptyTask(content))) {
        const pane=editor.vditor[mode]!.element
        if(!table){
          const lute=editor.vditor.lute
          const decision=planMarkdownListPaste(pane,content,md=>mode==='ir'?lute.Md2VditorIRDOM(md):lute.Md2VditorDOM(md))
          if(emptyTaskProofFailed){emptyTaskProofFailed=false;editor.tip('未改动原文，无法安全识别剪贴板的空任务，请切换分屏预览粘贴。',4000);return}
          if(decisionConsumes(decision)){
            if(decision.kind==='rejected')editor.tip('未改动原文：此处含有特殊格式，请粘贴到普通段落，或使用分屏源码。',3600)
            else if(decision.kind==='mutation'){
              const execution=executeClipboardMutation(decision.plan)
              if(execution.kind==='completed'){
                ;(editor as Vditor & {localCommitBlockPaste(nodes:HTMLElement[]):void}).localCommitBlockPaste(execution.value);flush()
              }
            }
            return
          }
        }
        const adapter=editor as Vditor & {localInsertMarkdownBlock(md:string,paragraph:HTMLElement,suffix?:string,inlinePrefix?:string):boolean}
        const decision=planMarkdownParagraphPaste(pane,content,table,(captured??data).types.includes('text/html'),
          (md,paragraph,suffix,inlinePrefix)=>adapter.localInsertMarkdownBlock(md,paragraph,suffix,inlinePrefix))
        if(decision.kind==='mutation'){
          const execution=executeClipboardMutation(decision.plan)
          if(execution.kind==='stale')return
          if(execution.value){flush();return}
          if(emptyTaskProofFailed){emptyTaskProofFailed=false;editor.tip('未改动原文，无法安全识别剪贴板的空任务，请切换分屏预览粘贴。',4000);return}
          // The existing detached Markdown witness declined this candidate,
          // without changing the DOM. Preserve the ordinary fallback below.
        }
      }
      if(!drop&&!composing&&!table&&(mode==='wysiwyg'||mode==='ir')&&insertPastedWebsite(
        editor.vditor[mode]!.element,mode,content,md=>mode==='ir'?editor!.vditor.lute.Md2VditorIRDOM(md):editor!.vditor.lute.Md2VditorDOM(md))){
        flush();return
      }
      const fallback:CommandDecision<{md:string;useMarkdown:boolean}> = table?
        {kind:'mutation',owner:'table',command:'table.pasteSpreadsheet',consume:true,plan:{md:table,useMarkdown:true}}:
        mode==='sv'?{kind:'mutation',owner:'source',command:'source.paste',consume:true,plan:{md:content,useMarkdown:true}}:
        {kind:'mutation',owner:'native',command:'native.pasteText',consume:true,plan:{md:drop?content:retainCopiedListQuote(content,captured??data,editor.vditor[mode]!.element,mode==='ir'),useMarkdown:false}}
      if(fallback.kind==='mutation'){
        // The textarea already canonicalizes CRLF/CR to LF. Supply that same
        // insertion before its native setRangeText computes the UTF-16 caret.
        // Keep clipboard intent/table and the rich/native owners unchanged.
        if(fallback.plan.useMarkdown)editor.insertMD(mode==='sv'&&fallback.plan.md.includes('\r')?fallback.plan.md.replace(/\r\n?/g,'\n'):fallback.plan.md)
        else document.execCommand('insertText',false,fallback.plan.md)
        flush()
      }
    }
    if(!captured||!captured.files.length&&!captured.fileReadError&&!/<img[\s/>]/i.test(html)&&!captured.rtf.includes('\\pict')){
      pasteText();return
    }
    if(mode!=='sv'){
        const pane=editor.vditor[mode]!.element,selection=pane.ownerDocument.getSelection()
        if(!selection?.rangeCount||!(e.target instanceof Node)||!pane.contains(e.target)||
            !pane.contains(selection.anchorNode)||!pane.contains(selection.focusNode))return
        const literal=(n:Node|null)=>{
          // Vditor's editable surface itself is a PRE, not a code fence.
          const code=(n instanceof Element?n:n?.parentElement)?.closest('pre,code')
          return !!code&&code!==pane&&pane.contains(code)
        }
        if(literal(selection.anchorNode)||literal(selection.focusNode)){
          editor.tip('未修改代码选区：图文请粘贴到正文；要粘贴纯文本，请按 Ctrl+Shift+V。',4200)
          return
        }
      }
      if(e.isTrusted)captureHistory(e.target)
    // Serialize consecutive pastes, but do not steal focus or restore a
    // previous selection once the user starts editing somewhere else.
    void upload([],async()=>{
      if(!editor)return
      flush()
      if(blocked||readOnly||reading||loading||composing)return
      const owner=editor,pane=owner.vditor[mode]!.element,version=sourceRevision,mountEpoch=epoch,authority=historyAuthority?.domain,intent=uploadIntent
      const sel=document.getSelection(),range=mode!=='sv'&&sel?.rangeCount?sel.getRangeAt(0).cloneRange():undefined
      const offsets=mode==='sv'?[(pane as HTMLTextAreaElement).selectionStart,(pane as HTMLTextAreaElement).selectionEnd]:undefined
      const focused=document.hasFocus()&&pane.contains(document.activeElement)
      const result=await planPartialPaste(captured,content,s=>owner.vditor.lute.HTML2Md(s),htmlText)
      if(owner!==editor||mountEpoch!==epoch||authority!==historyAuthority?.domain||version!==sourceRevision||intent!==uploadIntent||
         readOnly||blocked||reading||loading||composing||!pane.isConnected||focused&&(!document.hasFocus()||!pane.contains(document.activeElement))||
         offsets&&((pane as HTMLTextAreaElement).selectionStart!==offsets[0]||(pane as HTMLTextAreaElement).selectionEnd!==offsets[1])||
         range&&(!sel?.rangeCount||!pane.contains(range.startContainer)||!pane.contains(range.endContainer)||
           sel.getRangeAt(0).compareBoundaryPoints(Range.START_TO_START,range)!==0||
           sel.getRangeAt(0).compareBoundaryPoints(Range.END_TO_END,range)!==0))
        throw new Error('编辑位置已变更，未插入图文，请重新粘贴。')
      if(result.fragment)return result.fragment
      if(result.plain)pasteText(result.plain)
      if(result.notice)pasteNotice(result.notice)
    })
  }, true)
}
window.addEventListener('pagehide', () => {
  commandAstCache.invalidate();currentBlockModels.invalidate()
  clearPasteNotice()
  clearTimeout(cleanupTimer)
  for (const entry of urls.values()) void entry.promise.then(value => URL.revokeObjectURL(value), () => {})
  copyImages.clear();urls.clear()
})
