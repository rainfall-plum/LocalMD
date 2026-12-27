/** Keep a literal paste inside one editable rich-code node. Native multiline
 * insertText can split PRE/CODE into sibling elements: Vditor then serializes
 * only the first one, dropping the remainder of a real document on save. */
import {nativeRangeEvidence,type RichEditContext} from './edit-context-rich'
import type {CommandDecision} from './edit-command'
import {clipboardMutation,type ClipboardMutation} from './clipboard-command'
const delegate=():CommandDecision<never>=>({kind:'delegateNative'})
const rejected=(reason:string):CommandDecision<never>=>({kind:'rejected',owner:'code',reason,consume:true})
type Codec = { VditorDOM2Md(html:string):string; Md2VditorDOM(md:string):string }
export type LiteralRisk = 'none' | 'reject' | 'probe'
/** Run the Lute witness only for suspect inline shapes. A leading ZWSP in the
 * *existing* CODE is Vditor's caret sentinel, not evidence of a bad paste. */
export function codeLiteralRisk(clipboard:string, text:string, fenced:boolean, inCell:boolean):LiteralRisk {
  if (/[\u0000\u200b]/.test(clipboard)) return 'reject'
  if (fenced) return 'none'
  if (inCell && text.includes('\\|')) return 'probe'
  const leading = text[0]===' ' || (text[0]==='\u200b' && text[1]===' ')
  const trailing = text.endsWith(' ') || text.endsWith(' \u200b')
  return leading && trailing && /[^ \u200b]/.test(text) ? 'probe' : 'none'
}
const elementOf=(n:Node)=>n.nodeType===Node.ELEMENT_NODE?n as Element:n.parentElement
/** Lute decodes HTML entity spellings when serializing fenced code, and
 * its IR table serializer can interpret a pasted inline-code pipe as a new
 * cell. Decline before mutating the selection. No parsing outside code. */
export function lossyCodeClipboard(pane:HTMLElement, mode:'wysiwyg'|'ir', incoming:string,context?:RichEditContext):'entity'|'pipe'|'cell-pipe'|undefined {
  const sel=pane.ownerDocument.getSelection()
  if(!sel||sel.rangeCount!==1||!pane.isContentEditable)return
  const r=sel.getRangeAt(0)
  if(!pane.contains(r.startContainer)||!pane.contains(r.endContainer))return
  const start=elementOf(r.startContainer),end=elementOf(r.endContainer)
  const evidence=nativeRangeEvidence(context,pane,mode,sel,r)
  const a=evidence?evidence.start.code:start?.closest('code'),b=evidence?evidence.end.code:end?.closest('code')
  if(incoming.includes('|')){
    const cell=evidence?evidence.start.cell:start?.closest('td,th'),endCell=evidence?evidence.end.cell:end?.closest('td,th')
    if(mode==='ir'&&[a,b].some(c=>c?.closest('[data-type=code]')&&c.closest('td,th')))return 'pipe'
    // With structural pipe escaping in the rich serializers, a plain
    // single-line replacement inside one plain cell is now lossless.
    // All complex/cross-cell selections, code, authored escapes, and
    // multi-line content retain the existing conservative protection.
    if(cell&&cell===endCell&&!a&&!b&&Array.from(cell.childNodes).every(n=>n instanceof Text)&&
       cell.contains(r.startContainer)&&cell.contains(r.endContainer)&&!cell.closest('[contenteditable=false]')&&
       /^[\p{L}\p{N}\p{M} |.,:;!?-]*$/u.test(cell.textContent||'')&&
       /^[\p{L}\p{N}\p{M} |.,:;!?-]+$/u.test(incoming))return
    // In WYS a single code span is escaped by the specific code-paste path.
    // Allow that path. Plain GFM cells can silently shift away a neighbour on
    // the first save in either rich mode. Respect an existing escaping slash.
    if((cell||endCell)&&!(mode==='wysiwyg'&&a&&a===b&&cell===endCell)){
      let escapes=0
      if(cell&&/^[\\|]/.test(incoming)){
        const before=pane.ownerDocument.createRange()
        before.selectNodeContents(cell);before.setEnd(r.startContainer,r.startOffset)
        escapes=before.toString().match(/\\+$/)?.[0].length||0
      }
      for(const char of incoming){
        if(char==='\\'){escapes++;continue}
        if(char==='|'&&escapes%2===0)return 'cell-pipe'
        escapes=0
      }
    }
  }
  if(!a||a!==b||!a.closest('[data-type=code-block]')||a.closest('[contenteditable=false]'))return
  const original=a.textContent||''
  if(!incoming.includes('&')&&!original.includes('&'))return
  const upto=(n:Node,i:number)=>{const slice=pane.ownerDocument.createRange();slice.selectNodeContents(a);slice.setEnd(n,i);return slice.toString().length}
  const left=upto(r.startContainer,r.startOffset),right=upto(r.endContainer,r.endOffset)
  // Include both sides: pasting only "amp;" after an existing '&' (or
  // inserting 'a' into '&mp;') creates an entity just as pasting it whole.
  const prospective=original.slice(0,left)+incoming+original.slice(right)
  let probe:HTMLTemplateElement|undefined
  for(const match of prospective.matchAll(/&#(?:[0-9]+|[xX][\da-fA-F]+);|&[A-Za-z][A-Za-z\d]{1,31};/g)){
    if(match.index!+match[0].length<=left||match.index!>=left+incoming.length)continue
    if(match[0].startsWith('&#'))return 'entity'
    probe??=pane.ownerDocument.createElement('template')
    // Only the strict single reference above, never clipboard markup/HTML.
    probe.innerHTML='<i data-ref="'+match[0]+'"></i>'
    if(probe.content.firstElementChild?.getAttribute('data-ref')!==match[0])return 'entity'
  }
}

export function planCodeClipboardHazard(pane:HTMLElement,mode:'wysiwyg'|'ir',content:string,context?:RichEditContext):CommandDecision<never>{
  const hazard=lossyCodeClipboard(pane,mode,content,context)
  return hazard?rejected(hazard):delegate()
}
export function planRichCodePaste(pane:HTMLElement, clipboard:string, codec:Codec, composing=false,context?:RichEditContext):CommandDecision<ClipboardMutation<void>> {
  const sel=pane.ownerDocument.getSelection()
  if (!pane.isContentEditable || !sel || sel.rangeCount!==1) return delegate()
  const r=sel.getRangeAt(0),evidence=nativeRangeEvidence(context,pane,'wysiwyg',sel,r)
  const code=evidence?evidence.start.code:elementOf(r.startContainer)?.closest('code')
  const endCode=evidence?evidence.end.code:elementOf(r.endContainer)?.closest('code')
  // Chromium splits multiline cross-code selections into rich DOM blocks.
  // Lute can serialize the inserted BR as an extra literal code span `br`.
  // Decline before changing the DOM. Ordinary cross-format and single-line
  // selections keep their normal behavior; full source mode remains lossless.
  if (code!==endCode && (code||endCode) && /[\r\n]/.test(clipboard) &&
      pane.contains(r.startContainer)&&pane.contains(r.endContainer))return rejected('cross-lines')
  if (!code || !pane.contains(code) || !code.contains(r.endContainer) ||
      code.closest('[contenteditable=false],.vditor-wysiwyg__preview')) return delegate()
  const ancestor=code.closest('pre'),pre=ancestor===pane?null:ancestor
  if(pre && !(pre.matches('.vditor-wysiwyg__pre') && pre.parentElement?.matches('[data-type=code-block]')))return delegate()
  if(composing)return rejected('composing')
  // Existing editor WBR and decoration spans do not add text. Never flatten
  // a pre-existing structural break whose logical character offset is unclear.
  if(code.querySelector('br,div,p'))return rejected('unsafe')
  const offset=(node:Node,i:number)=>{const slice=pane.ownerDocument.createRange();slice.selectNodeContents(code);slice.setEnd(node,i);return slice.toString().length}
  const start=offset(r.startContainer,r.startOffset),end=offset(r.endContainer,r.endOffset)
  const original=code.textContent||'', lf=clipboard.replace(/\r\n?/g,'\n'), insertion=pre?lf:lf.replaceAll('\n',' ')
  const text=original.slice(0,start)+insertion+original.slice(end)
  const cell=!pre && code.closest('td,th')!==null
  const literal=codeLiteralRisk(clipboard,text,!!pre,cell)
  if(literal==='reject')return rejected('literal')
  let marker:string|undefined, fenceMarker:string|undefined
  if(pre){
    // Expand the *outer* fence if a pasted line could close it. Keep the
    // original delimiter for all ordinary pastes and never shorten it.
    let longest=0
    for(const m of text.matchAll(/^ {0,3}(\x60{3,})[ \t]*$/gm))longest=Math.max(longest,m[1].length)
    if(longest){
      if(longest>1024)return rejected('unsafe')
      const old=pre.parentElement?.getAttribute('data-marker')||'\x60\x60\x60'
      if(!/^\x60+$/.test(old)||old.length<=longest)fenceMarker='\x60'.repeat(longest+1)
    }
  }else if(text.includes('\x60') || literal==='probe'){
    // Lute may shorten markers. Only keep a proposed delimiter if a local
    // serialize/read round trip actually reproduces ONE unchanged code span.
    if(text.length>65536)return rejected('unsafe')
    let longest=0;for(const m of text.matchAll(/\x60+/g))longest=Math.max(longest,m[0].length)
    if(longest>=32)return rejected('unsafe')
    const ticks='\x60';const candidates=new Set([code.getAttribute('data-marker')||ticks,ticks.repeat(longest+1)])
    for(const trial of candidates){
      const doc=pane.ownerDocument
      const witness=cell?doc.createElement('table'):doc.createElement('p')
      witness.setAttribute('data-block','0')
      let container:HTMLElement=witness
      if(witness instanceof HTMLTableElement){
        // GFM interprets backslashes before a pipe differently inside cells.
        const header=witness.createTHead().insertRow()
        for(const title of ['QCCODE','QCNEXT']){const th=doc.createElement('th');th.textContent=title;header.append(th)}
        const row=witness.createTBody().insertRow()
        container=row.insertCell();row.insertCell().textContent='QCNEIGHBOR'
      }
      const c=doc.createElement('code');c.setAttribute('data-marker',trial);c.textContent=text
      container.append('QCLEFT ',c,' QCRIGHT')
      const sample=doc.createElement('template')
      sample.innerHTML=codec.Md2VditorDOM(codec.VditorDOM2Md(witness.outerHTML))
      const root=sample.content.firstElementChild
      if(sample.content.childElementCount!==1)continue
      const row=cell?root?.querySelector('tbody > tr'):null
      if(cell && (!row||row.parentElement?.childElementCount!==1||row.childElementCount!==2||row.lastElementChild?.textContent!=='QCNEIGHBOR'))continue
      const children=(cell?row?.firstElementChild:root)?.childNodes
      if(children?.length!==3 || children[1].nodeName!=='CODE' || children[0].nodeValue!=='QCLEFT ' ||
          ![' QCRIGHT','\u200b QCRIGHT'].includes(children[2].nodeValue||''))continue
      // Vditor can add one structural leading ZWSP to a code span, including
      // immediately after a complete-span replacement. Do not strip user text.
      const restored=children[1].textContent
      if(restored===text || (!text.startsWith('\u200b') && restored==='\u200b'+text)){marker=trial;break}
    }
    if(!marker)return rejected(literal==='probe'?'literal':'unsafe')
  }
  return {kind:'mutation',owner:'code',command:'code.pasteRich',consume:true,plan:clipboardMutation(pane,sel,r,()=>{
    const node=pane.ownerDocument.createTextNode(text)
    code.replaceChildren(node)
    if(marker)code.setAttribute('data-marker',marker)
    if(fenceMarker)pre!.parentElement!.setAttribute('data-marker',fenceMarker)
    const caret=pane.ownerDocument.createRange();caret.setStart(node,start+insertion.length);caret.collapse(true)
    sel.removeAllRanges();sel.addRange(caret)
    // Preserve the one existing editor input/render/undo path.
    code.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:insertion}))
  })}
}
/** IR shows the Markdown delimiters separately from the editable CODE. Native
 * multi-line insertText creates rich DIVs/BRs inside that source node; Lute
 * serializes only the first line (PRE), or splits the containing list (inline).
 * Insert one literal text node and let the existing IR input/undo path process it.
 * This is deliberately limited to a selection wholly inside the same CODE. */
export function planImmediateCodePaste(pane:HTMLElement, clipboard:string, composing=false,context?:RichEditContext):CommandDecision<ClipboardMutation<void>> {
  const selection=pane.ownerDocument.getSelection()
  if(!pane.isContentEditable||!selection||selection.rangeCount!==1)return delegate()
  const r=selection.getRangeAt(0),evidence=nativeRangeEvidence(context,pane,'ir',selection,r)
  const code=evidence?evidence.start.code:elementOf(r.startContainer)?.closest('code')
  if(!code||!pane.contains(code)||!code.contains(r.endContainer)||
    code.closest('[contenteditable=false],.vditor-ir__preview'))return delegate()
  const ancestor=code.closest('pre'),pre=ancestor===pane?null:ancestor
  const block=pre?.parentElement
  if(pre&&(!pre.matches('.vditor-ir__marker--pre')||!block?.matches('[data-type=code-block]')))return delegate()
  const inline=pre?null:code.closest('[data-type=code]')
  if(!pre&&!inline)return delegate()
  if(composing)return rejected('composing')
  if(code.querySelector('br,div,p'))return rejected('unsafe')
  const offset=(node:Node,i:number)=>{
    const slice=pane.ownerDocument.createRange()
    slice.selectNodeContents(code);slice.setEnd(node,i)
    return slice.toString().length
  }
  const start=offset(r.startContainer,r.startOffset),end=offset(r.endContainer,r.endOffset)
  const lf=clipboard.replace(/\r\n?/g,'\n'),insertion=pre?lf:lf.replaceAll('\n',' ')
  const source=code.textContent||'',text=source.slice(0,start)+insertion+source.slice(end)
  // IR's delimiters are separate DOM spans. The WYS witness cannot validate
  // them. Decline only the known lossy literal shapes; give the same source-mode
  // recovery message instead of silently trimming spaces or special characters.
  const literal=codeLiteralRisk(clipboard,text,!!pre,!!inline?.closest('td,th'))
  if(literal!=='none')return rejected('literal')
  let markers:Element[]|undefined,newMarker:string|undefined
  if(pre){
    const open=block?.querySelector(':scope > [data-type=code-block-open-marker]')
    const close=block?.querySelector(':scope > [data-type=code-block-close-marker]')
    const current=open?.textContent||''
    let longest=0
    for(const m of text.matchAll(/^ {0,3}(\x60{3,}|~{3,})[ \t]*$/gm)){
      if(current[0]===m[1][0])longest=Math.max(longest,m[1].length)
    }
    if(longest&&current.length<=longest){
      if(longest>1024||!open||!close||current!==close.textContent||
        !/^(\x60{3,}|~{3,})$/.test(current))return rejected('unsafe')
      markers=[open,close];newMarker=current[0].repeat(longest+1)
    }
  }else{
    // Endpoints are strictly within source CODE, not either delimiter span.
    const opening=code.previousElementSibling?.textContent||''
    const closing=code.nextElementSibling?.textContent||''
    if(!/^\x60+$/.test(opening)||closing!==opening)return rejected('unsafe')
    for(const m of text.matchAll(/\x60+/g))if(m[0].length>=opening.length)return rejected('unsafe')
    // Unlike WYS, IR has no local marker round-trip witness here. Pasted
    // literal delimiters are handled safely by the lossless source mode.
    if(insertion.includes('\x60'))return rejected('unsafe')
  }
  return {kind:'mutation',owner:'code',command:'code.pasteImmediate',consume:true,plan:clipboardMutation(pane,selection,r,()=>{
    const node=pane.ownerDocument.createTextNode(text);code.replaceChildren(node)
    if(markers&&newMarker)for(const marker of markers)marker.textContent=newMarker
    const caret=pane.ownerDocument.createRange();caret.setStart(node,start+insertion.length);caret.collapse(true)
    selection.removeAllRanges();selection.addRange(caret)
    code.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:insertion}))
  })}
}
