/** Keep a literal paste inside one editable rich-code node. Native multiline
 * insertText can split PRE/CODE into sibling elements: Vditor then serializes
 * only the first one, dropping the remainder of a real document on save. */
export type CodePaste = 'other' | 'inserted' | 'unsafe' | 'cross-lines' | 'composing' | 'literal'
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
export function pasteRichCode(pane:HTMLElement, clipboard:string, codec:Codec, composing=false):CodePaste {
  const sel=pane.ownerDocument.getSelection()
  if (!pane.isContentEditable || !sel || sel.rangeCount!==1) return 'other'
  const r=sel.getRangeAt(0), code=elementOf(r.startContainer)?.closest('code')
  const endCode=elementOf(r.endContainer)?.closest('code')
  // Chromium splits multiline cross-code selections into rich DOM blocks.
  // Lute can serialize the inserted BR as an extra literal code span `br`.
  // Decline before changing the DOM. Ordinary cross-format and single-line
  // selections keep their normal behavior; full source mode remains lossless.
  if (code!==endCode && (code||endCode) && /[\r\n]/.test(clipboard) &&
      pane.contains(r.startContainer)&&pane.contains(r.endContainer))return 'cross-lines'
  if (!code || !pane.contains(code) || !code.contains(r.endContainer) ||
      code.closest('[contenteditable=false],.vditor-wysiwyg__preview')) return 'other'
  const ancestor=code.closest('pre'),pre=ancestor===pane?null:ancestor
  if(pre && !(pre.matches('.vditor-wysiwyg__pre') && pre.parentElement?.matches('[data-type=code-block]')))return 'other'
  if(composing)return 'composing'
  // Existing editor WBR and decoration spans do not add text. Never flatten
  // a pre-existing structural break whose logical character offset is unclear.
  if(code.querySelector('br,div,p'))return 'unsafe'
  const offset=(node:Node,i:number)=>{const slice=pane.ownerDocument.createRange();slice.selectNodeContents(code);slice.setEnd(node,i);return slice.toString().length}
  const start=offset(r.startContainer,r.startOffset),end=offset(r.endContainer,r.endOffset)
  const original=code.textContent||'', lf=clipboard.replace(/\r\n?/g,'\n'), insertion=pre?lf:lf.replaceAll('\n',' ')
  const text=original.slice(0,start)+insertion+original.slice(end)
  const cell=!pre && code.closest('td,th')!==null
  const literal=codeLiteralRisk(clipboard,text,!!pre,cell)
  if(literal==='reject')return 'literal'
  let marker:string|undefined, fenceMarker:string|undefined
  if(pre){
    // Expand the *outer* fence if a pasted line could close it. Keep the
    // original delimiter for all ordinary pastes and never shorten it.
    let longest=0
    for(const m of text.matchAll(/^ {0,3}(\x60{3,})[ \t]*$/gm))longest=Math.max(longest,m[1].length)
    if(longest){
      if(longest>1024)return 'unsafe'
      const old=pre.parentElement?.getAttribute('data-marker')||'\x60\x60\x60'
      if(!/^\x60+$/.test(old)||old.length<=longest)fenceMarker='\x60'.repeat(longest+1)
    }
  }else if(text.includes('\x60') || literal==='probe'){
    // Lute may shorten markers. Only keep a proposed delimiter if a local
    // serialize/read round trip actually reproduces ONE unchanged code span.
    if(text.length>65536)return 'unsafe'
    let longest=0;for(const m of text.matchAll(/\x60+/g))longest=Math.max(longest,m[0].length)
    if(longest>=32)return 'unsafe'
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
    if(!marker)return literal==='probe'?'literal':'unsafe'
  }
  const node=pane.ownerDocument.createTextNode(text)
  code.replaceChildren(node)
  if(marker)code.setAttribute('data-marker',marker)
  if(fenceMarker)pre!.parentElement!.setAttribute('data-marker',fenceMarker)
  const caret=pane.ownerDocument.createRange();caret.setStart(node,start+insertion.length);caret.collapse(true)
  sel.removeAllRanges();sel.addRange(caret)
  // One ordinary editor input cycle: the existing Vditor block render, undo
  // history and LocalMD draft/save callbacks observe the same completed edit.
  code.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:insertion}))
  return 'inserted'
}