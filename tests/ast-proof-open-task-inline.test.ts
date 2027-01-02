import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {prepareInlineRows,planRowFormatting,rowFormattingComplete,rowFormattingSelectedRows,rowFormattingNoop,structuralRowSourceRange,structuralRowSourceRangeWithObservation,type InlineRowPick,type Pick} from '../editor/selection-conversion'

createRequire(import.meta.url)('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
function model(source:string){
 const m=buildBlockModel(source,39,render)
 if(!m.ok)throw Error(m.reason)
 return m.model
}
function rows(source:string,pick:Pick|InlineRowPick[]){
 const parts=prepareInlineRows(model(source),pick)
 expect(parts).toBeDefined()
 return parts!
}
describe('task semantic body boundaries (N05)',()=>{
 it.each(['[ ]','[x]','[X]'])('covers all editable content independent of the one syntax separator %s',marker=>{
  const source='- '+marker+' Alpha'
  for(const a of [5,6]){
   const parts=rows(source,{start:a,end:11})
   expect(rowFormattingComplete(parts)).toBe(true)
   expect(rowFormattingSelectedRows(parts)?.[0]).toMatchObject({index:0,item:0,start:a-5,end:6,complete:true,taskBodyStart:1})
   expect(rowFormattingNoop(parts,'clear')).toBe(true) // inline only; structural stage removes task
  }
  const rich=rows(source,[{index:0,item:0,start:1,end:6,observed:' Alpha'}])
  expect(rowFormattingComplete(rich)).toBe(true)
  const partial=rows(source,{start:7,end:11})
  expect(rowFormattingComplete(partial)).toBe(false)
 })
 it('does not mistake an additional author space for the task syntax separator',()=>{
  const source='- [ ]  Alpha'
  const missed=rows(source,{start:7,end:12}),covered=rows(source,{start:6,end:12})
  expect(rowFormattingComplete(missed)).toBe(false)
  expect(rowFormattingSelectedRows(missed)?.[0]).toMatchObject({taskBodyStart:1,start:2,end:7,complete:false})
  expect(rowFormattingComplete(covered)).toBe(true)
  expect(rowFormattingSelectedRows(covered)?.[0]).toMatchObject({taskBodyStart:1,start:1,end:7,complete:true})
 })
 it('keeps the separator and existing row offsets when clearing inline marks before the structural phase',()=>{
  const source='- [ ] **Alpha**',m=model(source),p={start:8,end:13}
  const parts=prepareInlineRows(m,p)!
  expect(parts).toBeDefined()
  expect(rowFormattingComplete(parts)).toBe(true)
  expect(rowFormattingNoop(parts,'clear')).toBe(false)
  expect(planRowFormatting(m,parts,'clear',render,true)?.expectedText).toBe('- [ ] Alpha')
  expect(planRowFormatting(m,parts,'clear',render)?.expectedText).toBe('- [ ] Alpha')
 })
 it('a selected syntax-only separator or a partial trailing row is not a complete body selection',()=>{
  const source='- [ ] Alpha\n- [ ] Beta'
  const separator=rows(source,{start:5,end:6})
  expect(rowFormattingComplete(separator)).toBe(false)
  const range=rows(source,{start:6,end:source.indexOf('Beta')+2})
  expect(rowFormattingComplete(range)).toBe(false)
  expect(rowFormattingSelectedRows(range)?.map(r=>r.complete)).toEqual([true,false])
 })
 it('a parent label does not imply selection of its nested child or trailing task',()=>{
  const source='- [ ] Alpha\n  - Child\n- [ ] Tail',parts=rows(source,{start:6,end:11})
  expect(rowFormattingComplete(parts)).toBe(true)
  expect(rowFormattingSelectedRows(parts)).toHaveLength(1)
  expect(rowFormattingSelectedRows(parts)?.[0]).toMatchObject({item:0,start:1,end:6,taskBodyStart:1})
 })
 it('uses the derived candidate observation and does not silently clamp stale after-coordinates',()=>{
  const before=model('- [ ] Alpha'),after=model('Alpha')
  const oldPick:InlineRowPick={index:0,item:0,start:1,end:6,observed:' Alpha'}
  expect(structuralRowSourceRange(before,oldPick)).toEqual({start:6,end:11})
  expect(structuralRowSourceRangeWithObservation(before,oldPick)).toEqual({start:6,end:11,pick:oldPick})
  const mapped:InlineRowPick={index:0,item:-1,start:0,end:5,observed:' Alpha'}
  expect(structuralRowSourceRangeWithObservation(after,mapped)).toEqual({start:0,end:5,pick:{...mapped,observed:'Alpha'}})
  expect(structuralRowSourceRangeWithObservation(after,{...mapped,end:6})).toBeUndefined()
 })
})
