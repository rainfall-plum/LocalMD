// A Shift+Enter continuation is part of its existing LI, not a nested item.
// Inspect only the primary label around the selection, never its child list.
// An ordinary Enter at a physical line end still starts another item.
const marks='strong,em,b,i,s,del,strike,span.vditor-ir__node:is([data-type=strong],[data-type=em],[data-type=s])'
const marker='span.vditor-ir__marker--bi,span.vditor-ir__marker--s,span.vditor-ir__node[data-type=s] > span.vditor-ir__marker'
const skip='wbr,'+marker
const atom='a,code,img,span.vditor-ir__node:is([data-type=code],[data-type=link])'
const barrier=Symbol('block')
type Leaf=Text|Element|typeof barrier
function* leaves(n:Node,back:boolean):Generator<Leaf>{
  if(n instanceof Text){yield n;return}
  if(!(n instanceof Element)||n.matches(skip))return
  if(n.matches('[contenteditable=false]')){yield barrier;return}
  if(n.matches(atom)){yield n;return}
  if(!n.matches(marks)){yield barrier;return}
  for(let c=back?n.lastChild:n.firstChild;c;c=back?c.previousSibling:c.nextSibling)yield* leaves(c,back)
}
function* adjacent(n:Node,owner:Element,back=false):Generator<Leaf>{
  for(let p:Node|null=n;p&&p!==owner;p=p.parentNode){
    for(let c=back?p.previousSibling:p.nextSibling;c;c=back?c.previousSibling:c.nextSibling){
      for(const leaf of leaves(c,back)){yield leaf;if(leaf===barrier)return}
    }
  }
}
function ownerOf(n:Text){
  let p=n.parentElement
  if(!p?.isContentEditable)return null
  while(p?.matches(marks))p=p.parentElement
  return p?.matches('li,li > p')&&p.isContentEditable?p:null
}
type Point={n:Text;i:number}
function point(n:Node,i:number):Point|null{
  if(n instanceof Element&&i>0){const end=n.childNodes[i-1];if(end instanceof Text){n=end;i=end.length}}
  if(!(n instanceof Text))return null
  const m=n.parentElement
  // IR displays Markdown delimiters. Only the *edges* of a complete
  // emphasis delimiter are content boundaries; editing its syntax is native.
  if(m?.matches(marker)){
    const w=m.parentElement
    if(!w?.matches(marks)||(i!==0&&i!==n.length))return null
    const open=m===w.firstElementChild
    const inside=open?i===n.length:i===0
    if(inside){for(const c of leaves(w,!open))if(c instanceof Text)return {n:c,i:open?0:c.length}}
    else{
      const next=open?w.previousSibling:w.nextSibling
      if(next instanceof Text)return {n:next,i:open?next.length:0}
    }
    return null
  }
  return {n,i}
}
function hasLineBefore(s:Point,label:Element){
  if(s.i&&s.n.data.lastIndexOf('\n',s.i-1)>=0)return true
  for(const leaf of adjacent(s.n,label,true))if(leaf instanceof Text&&leaf.data.includes('\n'))return true
  // Lute can normalize two consecutive soft breaks into separate P blocks
  // of a loose list item. Only an adjacent primary paragraph in this same
  // LI proves a continuation; do not cross a quote, fence or child list.
  return label.matches('li > p')&&!!label.previousElementSibling?.matches('p:not([contenteditable=false])')
}
function visibleChar(n:Text,i:number){
  while(i<n.length&&n.data.charCodeAt(i)===0x200b)i++
  return n.data[i]
}
function hasTail(e:Point,label:Element){
  let c=visibleChar(e.n,e.i)
  if(c!==undefined)return c!=='\n'
  for(const leaf of adjacent(e.n,label)){
    if(!(leaf instanceof Text))return leaf!==barrier
    c=visibleChar(leaf,0);if(c!==undefined)return c!=='\n'
  }
  return false
}

// Returns a synchronous, validated edit or leaves the native owner alone.
// Treat markup as markup, never as part of selected text. This matters for
// IR, where range.deleteContents() across emphasis can remove only one "**".
export function planContinuationBreak(r:Range):(()=>boolean)|null{
  const s=point(r.startContainer,r.startOffset),e=point(r.endContainer,r.endOffset)
  if(!s||!e)return null
  const label=ownerOf(s.n)
  if(!label||label!==ownerOf(e.n)||!hasLineBefore(s,label)||!hasTail(e,label))return null
  type Cut={n:Text;start:number;end:number;data:string}
  const cuts:Cut[]=[]
  function cut(n:Text,start:number,end:number){
    if(end<=start)return end===start
    const newline=n.data.indexOf('\n',start)
    if(newline>=0&&newline<end)return false
    cuts.push({n,start,end,data:n.data})
    return true
  }
  if(s.n===e.n){if(!cut(s.n,s.i,e.i))return null}
  else{
    if(!cut(s.n,s.i,s.n.length))return null
    let found=false
    for(const leaf of adjacent(s.n,label)){
      if(!(leaf instanceof Text))return null
      if(leaf===e.n){found=cut(leaf,0,e.i);break}
      if(!cut(leaf,0,leaf.length))return null
    }
    if(!found)return null
  }
  // At a mark edge insert outside the mark. For a selection crossing out
  // of a mark, its surviving left prefix stays marked, not the newline.
  let boundary:Element|null=null,after=false
  let atStart=s.i===0,atEnd=s.i===s.n.length
  for(let child:Node=s.n,p=s.n.parentElement;p&&p!==label;child=p,p=p.parentElement){
    const meaningful=(n:Node)=>n instanceof Text?n.length>0:!(n instanceof Element&&n.matches(skip))
    for(let n=child.previousSibling;atStart&&n;n=n.previousSibling)if(meaningful(n))atStart=false
    for(let n=child.nextSibling;atEnd&&n;n=n.nextSibling)if(meaningful(n))atEnd=false
    if(atStart){boundary=p;after=false}
    else if(atEnd||!p.contains(e.n)){boundary=p;after=true}
  }
  const dirty=new Set<Element>()
  for(const {n} of cuts)for(let p=n.parentElement;p&&p!==label;p=p.parentElement)dirty.add(p)
  const selection=window.getSelection(),startData=s.n.data
  const an=selection?.anchorNode,ao=selection?.anchorOffset,fn=selection?.focusNode,fo=selection?.focusOffset
  return ()=>{
    if(!label.isConnected||!label.isContentEditable||ownerOf(s.n)!==label||ownerOf(e.n)!==label||s.n.data!==startData||
      selection?.anchorNode!==an||selection?.anchorOffset!==ao||selection?.focusNode!==fn||selection?.focusOffset!==fo||
      cuts.some(c=>c.n.data!==c.data))return false
    for(const c of cuts)c.n.deleteData(c.start,c.end-c.start)
    let caret=s.n,at=s.i
    if(boundary){caret=document.createTextNode('\n');if(after)boundary.after(caret);else boundary.before(caret);at=0}
    else caret.insertData(at,'\n')
    for(const p of dirty)if(!p.contains(caret)&&![...leaves(p,false)].some(l=>l instanceof Text?l.length>0:true))p.remove()
    selection?.collapse(caret,at+1);return true
  }
}
