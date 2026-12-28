import {websiteAddress} from '../shared/websiteAddress'

/** The normal paste path owns code, nested links and multi-block selections. For
 * a single URL in prose insert only Lute's inline link, never a new paragraph.
 * The browser's native editing transaction retains selection, history and input. */
export function insertPastedWebsite(pane:HTMLElement,mode:'wysiwyg'|'ir',text:string,render:(md:string)=>string):boolean {
  const href=websiteAddress(text)
  if(!href)return false
  const sel=pane.ownerDocument.getSelection()
  if(!sel?.rangeCount)return false
  const range=sel.getRangeAt(0)
  const element=(node:Node)=>node instanceof Element?node:node.parentElement
  const a=element(range.startContainer),b=element(range.endContainer)
  const excluded='a, code, pre:not(.vditor-reset), [data-type="a"], [data-type^="html-"], [data-type*="math"], [contenteditable="false"], .vditor-ir__marker'
  const block='p,li,h1,h2,h3,h4,h5,h6,td,th'
  if(!a||!b||!pane.contains(a)||!pane.contains(b)||a.closest(excluded)||b.closest(excluded)||
     a.closest(block)!==b.closest(block)||(!range.collapsed&&range.cloneContents().querySelector(excluded)))return false
  const template=document.createElement('template')
  // Parse a fixed safe fixture, then populate text/attributes through DOM APIs:
  // query strings, parentheses and ampersands cannot become extra Markdown.
  template.innerHTML=render('<https://example.org/>')
  const node=template.content.firstElementChild?.firstElementChild
  if(mode==='wysiwyg'&&node instanceof HTMLAnchorElement){node.textContent=text;node.setAttribute('href',/^www\./i.test(text)?href:text)}
  else if(mode==='ir'&&node?.matches('span[data-type="a"]')){
    const label=node.querySelector(':scope > .vditor-ir__link'),dest=node.querySelector(':scope > .vditor-ir__marker--link')
    if(!label||!dest)return false
    label.textContent=text;dest.textContent=/^www\./i.test(text)?href:text
  }else return false
  return pane.ownerDocument.execCommand('insertHTML',false,node.outerHTML)
}
