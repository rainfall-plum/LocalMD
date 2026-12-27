// Structural unit doubles only. Real trusted Chrome input / exact UTF-8 BOM+CRLF
// saves and native undo/redo remain covered by s6-empty-task-performance.
import {afterEach, describe, expect, it, vi} from 'vitest'
import {captureEmptyTaskClear} from '../editor/empty-task-preservation'

afterEach(()=>vi.unstubAllGlobals())
function task(parts,selection,collapsed=false,cloneHazard=false){
 const observed={text:0,range:0,clone:0}
 class NodeDouble{
  parentElement=null
  nextSibling=null
  previousSibling=null
  contains(n){for(;n;n=n.parentElement)if(n===this)return true;return false}
  closest(q){for(let n=this;n;n=n.parentElement)if(n instanceof ElementDouble&&n.matches(q))return n;return null}
 }
 class TextDouble extends NodeDouble{
  constructor(data){super();this.data=data}
  get length(){return this.data.length}
  get textContent(){observed.text++;return this.data}
 }
 class ElementDouble extends NodeDouble{
  constructor(tagName,...nodes){super();this.tagName=tagName;this.childNodes=nodes;nodes.forEach((n,i)=>{n.parentElement=this;n.nextSibling=nodes[i+1]??null;n.previousSibling=nodes[i-1]??null})}
  get children(){return this.childNodes.filter(n=>n instanceof ElementDouble)}
  get firstElementChild(){return this.children[0]??null}
  get classList(){return {contains:n=>n==='vditor-task'&&this.tagName==='LI'}}
  matches(q){return q.split(',').some(s=>s.trim().toLowerCase()===this.tagName.toLowerCase()||s==='input[type="checkbox"]'&&this.tagName==='INPUT')}
  get textContent(){return this.childNodes.map(n=>n.textContent).join('')}
 }
 vi.stubGlobal('Text',TextDouble);vi.stubGlobal('Element',ElementDouble)
 const texts=parts.map(p=>new TextDouble(typeof p==='string'?p:p.inline))
 const direct=parts.map((p,i)=>typeof p==='string'?texts[i]:new ElementDouble('SPAN',texts[i]))
 const cb=new ElementDouble('INPUT'),li=new ElementDouble('LI',cb,...direct),pane=new ElementDouble('DIV',new ElementDouble('UL',li))
 const [a,ao,b,bo]=selection
 const offsets=texts.map((_,i)=>texts.slice(0,i).reduce((n,t)=>n+t.length,0))
 const total=texts.map(t=>t.data).join('')
 const range=(startContainer,startOffset,endContainer,endOffset)=>({
  startContainer,startOffset,endContainer,endOffset,
  get collapsed(){return this.startContainer===this.endContainer&&this.startOffset===this.endOffset},
  setStart(n,o){this.startContainer=n;this.startOffset=o},
  setEnd(n,o){this.endContainer=n;this.endOffset=o},
  toString(){observed.range++;return total.slice(offsets[texts.indexOf(this.startContainer)]+this.startOffset,offsets[texts.indexOf(this.endContainer)]+this.endOffset)},
  cloneContents(){observed.clone++;return {querySelector:()=>cloneHazard?{}:null}}
 })
 const target=range(texts[a],ao,texts[b],bo)
 const current=collapsed?range(texts[b],bo,texts[b],bo):target
 pane.ownerDocument={getSelection:()=>({rangeCount:1,getRangeAt:()=>current}),createRange:()=>range(texts[b],bo,texts[b],bo)}
 pane.isContentEditable=true
 const event={isTrusted:true,isComposing:false,target:pane,inputType:'deleteContentBackward',getTargetRanges:()=>[target]}
 return {pane,event,observed,li,cb}
}
describe('task clear partial-single-Text proof',()=>{
 it('never reads the full long primary label for a strict same-Text UTF-16 deletion, including DOM target ranges and inline text',()=>{
  const label=' '+'a'.repeat(65535)+'\u{1f600}'+'b'.repeat(65535)
  for(const [parts,range,collapsed] of [
   [[label],[0,65536,0,65538],false],
   [[label],[0,65536,0,65538],true],
   [[{inline:label}],[0,65536,0,65538],false],
   [[' begin',label],[1,65536,1,65538],false]
  ]){
   const x=task(parts,range,collapsed)
   expect(captureEmptyTaskClear(x.pane,x.event)).toBeUndefined()
   expect(x.observed).toEqual({text:0,range:0,clone:0})
  }
 })
 it('retains the full witness path when the entire label (with or without one leading syntax space) is selected',()=>{
  for(const [parts,range,collapsed] of [
   [[' A'],[0,1,0,2],false],
   [[' A'],[0,1,0,2],true],
   [[' A'],[0,0,0,2],false],
   [[' \u{1f600}'],[0,1,0,3],false],
   [[' '+ 'a'.repeat(131072)],[0,1,0,131073],false],
   [[' A',{inline:'B'}],[0,1,1,1],false]
  ]){
   const x=task(parts,range,collapsed)
   const w=captureEmptyTaskClear(x.pane,x.event);expect(w?.pane).toBe(x.pane);expect(w?.li).toBe(x.li);expect(w?.cb).toBe(x.cb);expect(w?.inputType).toBe('deleteContentBackward')
   expect(x.observed.text).toBeGreaterThan(0);expect(x.observed.range).toBe(1);expect(x.observed.clone).toBe(1)
  }
 })
 it('falls through on multi-Text partial selections, almost-full selections and guarded full selections',()=>{
  for(const [parts,range,hazard] of [
   [[' AB','CD'],[0,2,1,1],false],
   [[' A','B'],[0,1,0,2],false],
   [[' A'],[0,1,0,2],true]
  ]){
   const x=task(parts,range,false,hazard)
   expect(captureEmptyTaskClear(x.pane,x.event)).toBeUndefined()
   expect(x.observed.text).toBeGreaterThan(0);expect(x.observed.range).toBe(1)
   expect(x.observed.clone).toBe(hazard?1:0)
  }
 })
 it('rejects untrusted events and keeps the same proof for genuine forward-delete shape',()=>{
  const x=task([' AB'],[0,1,0,2]);x.event.isTrusted=false
  expect(captureEmptyTaskClear(x.pane,x.event)).toBeUndefined();expect(x.observed).toEqual({text:0,range:0,clone:0})
  const y=task([' AB'],[0,1,0,2]);y.event.inputType='deleteContentForward'
  expect(captureEmptyTaskClear(y.pane,y.event)).toBeUndefined();expect(y.observed).toEqual({text:0,range:0,clone:0})
 })
})
