import {foldDisclosureFor} from './folds'
import type {TaskStripRect} from './task-strip-placement'

const rect=(l:number,t:number,r:number,b:number)=>new DOMRect(l,t,Math.max(0,r-l),Math.max(0,b-t))
const atomic='img,svg,canvas,input,video,audio,iframe,table,pre,hr,button,[contenteditable="false"],[data-type=code-block],[data-type=math-block]'
const inline='a,code,strong,b,i,em,s,del,mark,u,kbd,sub,sup'
/** Read only the neighborhood into which this strip may move. Walk siblings
 * outward along the path to the editor, NOT the editor's DOM from its start.
 * Subtrees outside the band are skipped. Opaque/budget-exhausted regions
 * remain occupied rather than treating unmeasured content as empty space. */
export function listStripGeometry(item:HTMLElement,area:HTMLElement,caret:Range|undefined,line:DOMRect,
  itemBox:DOMRect,view:TaskStripRect,height:number,primary:HTMLInputElement|undefined,wideSearch=false){
  // Most strips fit at the line tail. Expand only if the near shelves all fail.
  const margin=wideSearch?Math.min(720,height*16+24):height*3+12
  const band={...view,top:Math.max(view.top,line.top-margin),bottom:Math.min(view.bottom,line.bottom+margin)}
  const intersectsBand=(r:DOMRect)=>r.bottom>band.top-6&&r.top<band.bottom+6
  const cy=(line.top+line.bottom)/2
  const caretX=caret&&line.width<1?line.left:itemBox.left
  let lineLeft=caretX,lineRight=caretX,lineTop=line.top,lineBottom=line.bottom
  const prose=new Map<string,DOMRect>(),markers=new Map<string,DOMRect>(),controls:DOMRect[]=[],seen=new Set<Element>()
  const unknownZones=new Map<number,DOMRect>()
  // Consolidate same-line fragments before testing candidates. Text ranges
  // provide painted line boxes; block boxes must not be used as text tails.
  function ink(r:DOMRect,active:boolean){
    if(!r.height||!r.width||!intersectsBand(r))return
    if(active&&cy>=r.top-.5&&cy<=r.bottom+.5){
      lineLeft=Math.min(lineLeft,r.left);lineRight=Math.max(lineRight,r.right)
      lineTop=Math.min(lineTop,r.top);lineBottom=Math.max(lineBottom,r.bottom)
    }
    const key=r.top+':'+r.bottom,prev=prose.get(key)
    if(!prev)prose.set(key,r)
    else if(r.left<prev.left||r.right>prev.right)prose.set(key,rect(Math.min(r.left,prev.left),r.top,Math.max(r.right,prev.right),r.bottom))
  }
  function unknown(r:DOMRect,active=false){
    // If measuring a pathological subtree would exceed budget, its contents
    // might include controls or more of the caret row. This envelope stays
    // hard even in the selection-pair fallback.
    if(!r.width||!r.height||!intersectsBand(r))return
    const t=Math.max(band.top,r.top),b=Math.min(band.bottom,r.bottom)
    if(b<=t)return
    // Never merge disjoint, unknown prefix and suffix across the known
    // middle of a long document. Three directional envelopes bound cost.
    const zone=b<cy?0:t>cy?2:1,old=unknownZones.get(zone)
    unknownZones.set(zone,old?rect(Math.min(old.left,r.left),Math.min(old.top,t),Math.max(old.right,r.right),Math.max(old.bottom,b)):rect(r.left,t,r.right,b))
    if(active&&cy>=t&&cy<=b){lineLeft=Math.min(lineLeft,r.left);lineRight=Math.max(lineRight,r.right)}
  }
  function protect(el:Element){
    if(seen.has(el))return;seen.add(el)
    const r=el.getBoundingClientRect()
    if(r.width&&r.height&&intersectsBand(r))controls.push(r)
  }
  function marker(li:HTMLElement,r:DOMRect){
    const fold=li.hasAttribute('data-lmd-fold')&&foldDisclosureFor(li)
    if(fold&&!fold.hidden)protect(fold)
    if(fold||li.classList.contains('vditor-task'))return
    const list=li.parentElement
    if(!list||!r.height||r.top>band.bottom+6||r.top+Math.max(32,line.height*2)<band.top-6)return
    // ::marker has no DOM rectangle. Reserve the list's actual inline
    // padding lane at the item's first line, not a guessed marker width.
    const m=rect(Math.min(list.getBoundingClientRect().left,r.left),r.top,r.left,Math.min(r.bottom,r.top+Math.max(20,line.height)))
    if(m.width&&m.height){
      // Same physical marker column, e.g. 12 sibling bullet items, is one
      // narrow joint guard. Do not pass every neighboring text run.
      const key=m.left+':'+m.right,prev=markers.get(key)
      markers.set(key,prev?rect(m.left,Math.min(m.top,prev.top),m.right,Math.max(m.bottom,prev.bottom)):m)
    }
  }
  const range=document.createRange(),budget={nodes:128}
  function glyphs(n:Text,owner:Element,active:boolean){
    if(!n.length)return
    // Bound the text handed to Blink even for a single huge wrapped node.
    const max=2048,focus=caret?.startContainer===n?caret.startOffset:undefined
    if(n.length>max&&focus===undefined){unknown(owner.getBoundingClientRect(),active);return}
    const lo=n.length>max?Math.min(n.length-max,Math.max(0,focus!-max/2)):0,hi=Math.min(n.length,lo+max)
    range.setStart(n,lo);range.setEnd(n,hi)
    const rs=range.getClientRects()
    for(const r of rs)ink(r,active)
    if(rs.length){
      // Retain a conservative envelope for any deliberately unsampled
      // prefix/suffix; these are neighbors, not the active text anchor.
      if(lo)unknown(rect(view.left,band.top,view.right,Math.min(band.bottom,rs[0].bottom)),active)
      if(hi<n.length)unknown(rect(view.left,Math.max(band.top,rs[rs.length-1].top),view.right,band.bottom),active)
    }
  }
  function visit(n:Node,active:boolean,depth:number):DOMRect|undefined{
    budget.nodes--
    if(n instanceof Text){if(n.parentElement)glyphs(n,n.parentElement,active);return}
    if(!(n instanceof HTMLElement)&&!(n instanceof SVGElement))return
    const r=n.getBoundingClientRect()
    if(!r.height||!intersectsBand(r))return r
    if(n.matches(atomic)){
      if(n.matches('input[type=checkbox],button'))protect(n)
      ink(r,active);return r
    }
    if(n.tagName==='LI'){marker(n as HTMLElement,r);active=n===item}
    if(n.tagName==='BR'||n.tagName==='WBR')return r
    if(n.matches(inline)){
      // Element fragments include the background/padding of inline code.
      // For enormously wrapped elements use bounded text windows instead.
      if(r.height<=band.bottom-band.top+80)for(const fragment of n.getClientRects())ink(fragment,active)
    }
    if(depth>12||budget.nodes<=0){unknown(r,active);return r}
    let next=n.firstChild
    // A sibling branch can itself be a list of thousands. The common case
    // is a few direct in-band items; never enumerate the rest to find them.
    if(n.matches('ol,ul')&&n.childElementCount>16){
      let a=0,b=n.childElementCount
      while(a<b){
        const k=(a+b)>>>1
        if(n.children[k].getBoundingClientRect().bottom<band.top-6)a=k+1;else b=k
      }
      next=n.children[a]??null
    }
    for(let c=next;c;c=c.nextSibling){
      if(budget.nodes<=0){unknown(r,active);break}
      const b=visit(c,active,depth+1)
      if(b?.height&&b.top>=band.bottom+6&&c instanceof Element&&c.matches('li,p,ol,ul,blockquote,pre,table,h1,h2,h3,h4,h5,h6'))break
    }
    return r
  }

  visit(item,true,0)
  for(let child:HTMLElement|null=item,depth=0;child&&child!==area;child=child.parentElement,depth++){
    if(depth>16){unknown(rect(view.left,band.top,view.right,band.bottom),true);break}
    if(child!==item&&child.tagName==='LI')marker(child,child.getBoundingClientRect())
    for(const dir of ['previousSibling','nextSibling'] as const){
      let bound=dir==='previousSibling'?child.getBoundingClientRect().top:child.getBoundingClientRect().bottom
      for(let s=child[dir],i=0;s;s=s[dir],i++){
        if(i>=12||budget.nodes<=0){
          unknown(dir==='previousSibling'?rect(view.left,band.top,view.right,Math.min(bound,band.bottom)):
            rect(view.left,Math.max(bound,band.top),view.right,band.bottom),false);break
        }
        const b=visit(s,false,0)
        if(b?.height){
          if(dir==='previousSibling'?b.bottom<=band.top-6:b.top>=band.bottom+6)break
          bound=dir==='previousSibling'?b.top:b.bottom
        }
      }
    }
  }
  if(primary){
    const box=primary.getBoundingClientRect()
    if(box.bottom>=lineTop&&box.top<=lineBottom)lineRight=Math.max(lineRight,box.right)
  }
  return {band,line:rect(lineLeft,lineTop,lineRight,lineBottom),controls:[...controls,...markers.values(),...unknownZones.values()],text:[...prose.values()]}
}