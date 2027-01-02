import {beforeAll,it,expect} from 'vitest'
import {createRequire} from 'node:module'
import {buildBlockModel,type BlockModel} from '../editor/block-model'
import {prepareInlineRows,planRowFormatting,rowFormattingComplete,rowFormattingSelectedRows,type InlineRowPick,type Pick} from '../editor/selection-conversion'
import {planSelectionStructuralRules,structuralSelectionAfter,structuralSelectionRequiresWitness} from '../editor/selection-structural-rules'

const require=createRequire(import.meta.url)
let render:(md:string)=>string
beforeAll(()=>{
 require('../node_modules/vditor/dist/js/lute/lute.min.js')
 const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(md:string)=>string}}}).Lute.New()
 render=md=>lute.RenderJSON(md)
})
function modelFor(md:string):BlockModel{
 const result=buildBlockModel(md,1,render)
 if(!result.ok)throw Error(result.reason)
 return result.model
}
function clear(md:string,pick:Pick|InlineRowPick[]){
 const model=modelFor(md),parts=prepareInlineRows(model,pick)
 if(!parts)return {}
 const rows=rowFormattingSelectedRows(parts)
 if(!rows)return {parts}
 const inline=planRowFormatting(model,parts,'clear',render)
 const intermediate=inline&&modelFor(inline.expectedText)
 const plan=planSelectionStructuralRules(model,rows,'clear',render,intermediate,inline)
 return {parts,rows,inline,plan}
}
it.each(['- [ ] Alpha','- [x] Alpha','- [X] Alpha'])('clears the complete visible task body and proves new coordinates: %s',md=>{
 for(const start of [5,6]){
  const {parts,rows,plan}=clear(md,{start,end:md.length})
  expect(parts&&rowFormattingComplete(parts)).toBe(true)
  expect(rows?.[0]).toMatchObject({taskBodyStart:1,complete:true,start:start-5,end:6})
  expect(plan?.expectedText).toBe('Alpha')
  expect(plan&&structuralSelectionRequiresWitness(plan)).toBe(true)
  expect(plan&&structuralSelectionAfter(plan,render)).toEqual({start:0,end:5,rows:[{
   index:0,item:-1,path:undefined,cell:undefined,start:0,end:5,observed:'Alpha',
  }]})
 }
})
it('uses exact rich task label offsets and new candidate observation instead of the old marker gap',()=>{
 const result=clear('- [ ] Alpha',[{index:0,item:0,start:1,end:6,observed:' Alpha'}])
 expect(result.plan?.expectedText).toBe('Alpha')
 expect(result.plan&&structuralSelectionAfter(result.plan,render)?.rows?.[0]).toMatchObject({start:0,end:5,observed:'Alpha'})
})
it('combines full inline Clear and full task Clear without an intermediate write',()=>{
 const md='- [ ] **Alpha**'
 const {inline,plan}=clear(md,[{index:0,item:0,start:1,end:6,observed:' Alpha'}])
 expect(inline?.expectedText).toBe('- [ ] Alpha')
 expect(plan?.baseText).toBe(md)
 expect(plan?.expectedText).toBe('Alpha')
 expect(plan&&structuralSelectionRequiresWitness(plan)).toBe(true)
 expect(plan&&structuralSelectionAfter(plan,render)).toMatchObject({start:0,end:5,rows:[{index:0,item:-1,start:0,end:5,observed:'Alpha'}]})
})
it('keeps legal unselected child list and adjacent task as independently proved owners',()=>{
 const md='- [ ] Alpha\n  - Kid\n- [ ] Beta'
 const {plan}=clear(md,{start:6,end:11})
 expect(plan?.expectedText).toBe('Alpha\n\n- Kid\n\n- [ ] Beta')
 expect(plan&&structuralSelectionAfter(plan,render)).toMatchObject({start:0,end:5,rows:[{index:0,item:-1,start:0,end:5,observed:'Alpha'}]})
})
it('restores the second identical task label by source order rather than text search',()=>{
 const md='- [ ] Alpha\n- [ ] Alpha'
 const {plan}=clear(md,[{index:0,item:1,start:1,end:6,observed:' Alpha'}])
 expect(plan?.expectedText).toBe('- [ ] Alpha\n\nAlpha')
 expect(plan&&structuralSelectionAfter(plan,render)).toMatchObject({start:13,end:18,rows:[{index:1,item:-1,start:0,end:5,observed:'Alpha'}]})
})
it('does not mistake an unselected authored second space for task grammar',()=>{
 const md='- [ ]  Alpha'
 const partial=clear(md,{start:7,end:12})
 expect(partial.parts&&rowFormattingComplete(partial.parts)).toBe(false)
 expect(partial.plan).toBeUndefined()
 const full=clear(md,{start:6,end:12})
 expect(full.plan).toBeUndefined() // raw/projection of an authored leading space remains unproved
})
it('does not promote a loose task with a second direct paragraph from a selected primary label',()=>{
 const md='- [ ] Alpha\n\n  Beta'
 const result=clear(md,{start:6,end:11})
 expect(result.plan).toBeUndefined()
})
it('does not turn a partial task body clear into structural conversion',()=>{
 const result=clear('- [ ] **Alpha**',[{index:0,item:0,start:2,end:4,observed:' Alpha'}])
 expect(result.parts&&rowFormattingComplete(result.parts)).toBe(false)
 expect(result.plan).toBeUndefined()
})
it('does not produce a caret-only authority for a newly certified nested task promotion',()=>{
 const md='- Parent\n\n  - [ ] Alpha\n- Tail'
 const at=md.indexOf('Alpha')
 const {plan}=clear(md,{start:at,end:at+5})
 if(plan){
  const after=structuralSelectionAfter(plan,render)
  expect(structuralSelectionRequiresWitness(plan)).toBe(true)
  // Either exact reconstructed row coordinates or no authority at all.
  if(after)expect(after.rows?.every(row=>typeof row.observed==='string')).toBe(true)
 }
})
