import DOMPurify from 'dompurify'
import { grammarFor } from './code-languages'

type Highlighter = {getLanguage:(language:string)=>unknown;highlight:(source:string,options:{language:string;ignoreIllegals:boolean})=>{value:string}}
const groups:Record<string,string>={}
for (const [tone,classes] of Object.entries({
  keyword:'keyword selector-tag operator', type:'type built_in',
  string:'string regexp addition', number:'number literal', comment:'comment quote',
  name:'name title selector-class selector-id', property:'attr attribute variable property symbol selector-attr selector-pseudo',
  meta:'meta section doctag bullet link template-tag template-variable', deletion:'deletion', base:'subst'
})) for(const name of classes.split(' '))groups['hljs-'+name]=tone

/** Generated tokens are decoration only. Never accept altered source text from a grammar. */
export function tokenFragment(source:string,grammar:string,hl:Highlighter){
  const markup=hl.highlight(source,{language:grammar,ignoreIllegals:true}).value
  const fragment=DOMPurify.sanitize(markup,{ALLOWED_TAGS:['span'],ALLOWED_ATTR:['class'],
    ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false,RETURN_DOM_FRAGMENT:true})
  if(!fragment || fragment.textContent!==source)return null
  for(const el of fragment.querySelectorAll<HTMLElement>('span[class]')){
    const name=[...el.classList].find(cls=>Object.hasOwn(groups,cls))
    if(name)el.dataset.lmdTone=groups[name]
  }
  return fragment
}

// The editable Vditor source must contain no coloring spans: even temporary
// DOM wrappers can corrupt the caret, undo, composition or Markdown serialization.
export function editableCodeColors(root:HTMLElement,getHL:()=>Highlighter|undefined,skip:(tag:string)=>boolean){
  if(typeof Highlight==='undefined'||!CSS.highlights)return ()=>{}
  const names=new Set<string>()
  let frame=0,composing=false
  let previous:{el:HTMLElement;source:string;tag:string;nodes:Text[]}|undefined
  function clear(){
    for(const name of names)CSS.highlights.delete(name)
    names.clear();previous=undefined
  }
  function paint(){
    frame=0
    const sel=document.getSelection(),anchor=sel?.focusNode
    const block=(anchor instanceof Element?anchor:anchor?.parentElement)?.closest('[data-type=code-block]')
    const code=block?.querySelector<HTMLElement>(':scope > :is(.vditor-wysiwyg__pre,.vditor-ir__marker--pre) > code')
    if(composing||document.documentElement.dataset.reading==='yes'||!code||!root.contains(code)||
      !code.isContentEditable||!code.getClientRects().length){clear();return}
    const tag=[...code.classList].find(x=>x.startsWith('language-'))?.slice(9).toLowerCase()??''
    const grammar=grammarFor(tag),hl=getHL(),source=code.textContent??''
    // Bound additional work on every keystroke. Large blocks remain fully
    // editable and the existing rendered preview still has its own larger cap.
    if(!hl||!source||source.length>16384||skip(tag)||!hl.getLanguage(grammar)||grammar==='plaintext'){clear();return}
    const walker=document.createTreeWalker(code,NodeFilter.SHOW_TEXT),nodes:Text[]=[]
    while(walker.nextNode())if(walker.currentNode.textContent)nodes.push(walker.currentNode as Text)
    if(previous?.el===code&&previous.source===source&&previous.tag===tag&&nodes.length===previous.nodes.length&&
      nodes.every((node,i)=>previous!.nodes[i]===node))return
    clear()
    try{
      const tree=tokenFragment(source,grammar,hl)
      if(!tree)return
      const tokens=document.createTreeWalker(tree,NodeFilter.SHOW_TEXT)
      const marks=new Map<string,Highlight>()
      let idx=0,offset=0,ranges=0
      while(tokens.nextNode()){
        const text=tokens.currentNode as Text,tone=text.parentElement?.closest<HTMLElement>('[data-lmd-tone]')?.dataset.lmdTone
        let left=text.length
        while(left){
          const node=nodes[idx]
          if(!node)return
          const count=Math.min(left,node.length-offset)
          if(tone){
            if(++ranges>2000)return
            const mark=marks.get(tone)??new Highlight()
            if(!marks.has(tone))marks.set(tone,mark)
            const range=new StaticRange({startContainer:node,startOffset:offset,endContainer:node,endOffset:offset+count})
            mark.add(range)
          }
          left-=count;offset+=count
          if(offset===node.length){idx++;offset=0}
        }
      }
      for(const [tone,mark] of marks){
        const key='lmd-code-'+tone;CSS.highlights.set(key,mark);names.add(key)
      }
      previous={el:code,source,tag,nodes}
    }catch{clear()} // unsupported browser or grammar: leave the original source unpainted
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(paint)}
  for(const event of ['selectionchange','input','keyup','pointerup','focusin','focusout'])document.addEventListener(event,schedule,true)
  document.addEventListener('compositionstart',()=>{composing=true;clear()},true)
  document.addEventListener('compositionend',()=>{composing=false;schedule()},true)
  return schedule
}
