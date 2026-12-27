import {describe,it,expect} from 'vitest'
import {captureSelectionWitness,captureListSelectionWitness,restoreSelectionWitness,restoreListSelectionWitness,proveSelectionProjection} from '../editor/history-selection'
import type {EditMode} from '../editor/edit-context'
const max=256*1024,within='x'.repeat(max),beyond=within+'x'
const modes:EditMode[]=['wysiwyg','ir','sv']
const witness=(mode:EditMode)=>({kind:'source' as const,mode,anchor:0,focus:0})
describe('history selection proof budget',()=>{
 for(const mode of modes)it(mode+' skips all DOM/native projection reads above supported source budget',()=>{
  let reads=0,projects=0
  const pane=new Proxy({}, {get(){reads++;throw Error('overbudget DOM read')}}) as HTMLElement
  expect(captureSelectionWitness(mode,pane,beyond)).toEqual({kind:'unknown',mode})
  expect(captureListSelectionWitness(mode,pane,beyond)).toEqual({kind:'unknown',mode})
  expect(restoreSelectionWitness(mode,pane,beyond,witness(mode))).toBe(false)
  expect(restoreListSelectionWitness(mode,pane,beyond,witness(mode))).toBe(false)
  expect(proveSelectionProjection(mode,beyond,witness(mode),()=>{projects++;throw Error('overbudget Lute projection')})).toBe(false)
  expect(reads).toBe(0);expect(projects).toBe(0)
 })
 it('exact case is allowed by the SV destination proof without a projector',()=>{
  let projects=0
  expect(proveSelectionProjection('sv',within,witness('sv'),()=>{projects++;return ''})).toBe(true)
  expect(proveSelectionProjection('sv',beyond,witness('sv'),()=>{projects++;return ''})).toBe(false)
  expect(projects).toBe(0)
 })
 it('counts UTF16 rather than bytes and does not split surrogate boundaries',()=>{
  const text='😀'.repeat(max/2)
  expect(text.length).toBe(max)
  expect(proveSelectionProjection('sv',text,{kind:'source',mode:'sv',anchor:max,focus:max-2})).toBe(true)
  expect(proveSelectionProjection('sv',text,{kind:'source',mode:'sv',anchor:max,focus:max-1})).toBe(false)
  expect(proveSelectionProjection('sv',text+'a',witness('sv'))).toBe(false)
 })
})
