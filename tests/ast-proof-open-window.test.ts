import {createRequire} from 'node:module'
import {describe,expect,it} from 'vitest'
import {provedPlainWindow,plainPlanWithinSourceBudget,rebasePlainPlan} from '../editor/selection-plain-window'
import {planRowFormatting,prepareInlineRows} from '../editor/selection-conversion'
import type {RenderAstJson} from '../editor/ast-view'

createRequire(import.meta.url)('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render:RenderAstJson=s=>lute.RenderJSON(s)
const paragraphs=(last:number)=>[...Array.from({length:512},()=> 'A'.repeat(125)),'Z'.repeat(last)]
function fixture(last:number){
 const lines=paragraphs(last),source=lines.join('\n\n'),window=provedPlainWindow(source,7,0,1,render)
 if(!window)throw Error('The existing pure paragraph window was not proved')
 const parts=prepareInlineRows(window.model,{start:0,end:window.model.source.length})
 if(!parts)throw Error('The selected ordinary rows were not proved')
 const preview=planRowFormatting(window.model,parts,'bold',render,true)
 const full=planRowFormatting(window.model,parts,'bold',render)
 if(!preview||!full)throw Error('Expected local B candidates')
 const expected=['**'+lines[0]+'**','**'+lines[1]+'**',...lines.slice(2)].join('\n\n')
 return {source,window,preview,full,expected}
}
describe('a plain-window preview respects the existing reassembled source limit',()=>{
 it.each([
  [504,65528,65536,true],
  [505,65529,65537,false]
 ] as const)('with a %i-unit final paragraph and %i-unit base, exact candidate %i is available iff it fits',(last,before,after,allowed)=>{
  const {source,window,preview,full,expected}=fixture(last)
  expect(source.length).toBe(before)
  expect(expected.length).toBe(after)
  expect(window.rootCount).toBe(513)
  expect(full.expectedText.length-window.model.source.length).toBe(8)
  expect(plainPlanWithinSourceBudget(window,preview)).toBe(allowed)
  expect(plainPlanWithinSourceBudget(window,full)).toBe(allowed)
  const parsed:string[]=[]
  const track:RenderAstJson=s=>{parsed.push(s);return render(s)}
  // Even a dimensionally valid preview or copied plan is never a full
  // observation. No parser call is permitted on these untrusted candidates.
  expect(rebasePlainPlan(window,preview,track)).toBeUndefined()
  expect(rebasePlainPlan(window,{...full},track)).toBeUndefined()
  expect(parsed).toEqual([])
  const edit=rebasePlainPlan(window,full,track)
  if(allowed){
   expect(edit?.baseText).toBe(source)
   expect(edit?.expectedText).toBe(expected)
   expect(parsed).toEqual([expected])
  }else{
   expect(edit).toBeUndefined()
   expect(parsed).toEqual([])
  }
 },30_000)
 it('does not authorize synthetic windows, mismatched revisions or invalid local edit sizes',()=>{
  const {window,preview,full}=fixture(504)
  expect(plainPlanWithinSourceBudget({...window},preview)).toBe(false)
  expect(plainPlanWithinSourceBudget(window,{...preview,baseRevision:window.model.revision+1})).toBe(false)
  expect(plainPlanWithinSourceBudget(window,{...preview,baseText:'Other'})).toBe(false)
  expect(plainPlanWithinSourceBudget(window,{...preview,start:-1})).toBe(false)
  expect(plainPlanWithinSourceBudget(window,{...preview,end:window.model.source.length+1})).toBe(false)
  expect(plainPlanWithinSourceBudget(window,{...preview,expectedText:preview.expectedText+'X'})).toBe(false)
  // An unchanged-length near miss may pass the *size* check, but not the
  // existing authenticated plan or complete candidate proof.
  const forged={...full,expectedText:full.expectedText.replace('A','B')}
  expect(plainPlanWithinSourceBudget(window,forged)).toBe(true)
  expect(rebasePlainPlan(window,forged,render)).toBeUndefined()
 },30_000)
})
