import {createRequire} from 'node:module'
import {expect,it,describe} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {provedPlainWindow,rebasePlainPlan} from '../editor/selection-plain-window'
import {planRowFormatting,prepareInlineRows,rowSelectionAfter} from '../editor/selection-conversion'
const req=createRequire(import.meta.url);req('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
const doc=(n:number)=>['Before','Alpha','Bravo','After',...Array.from({length:n-4},(_,i)=>'Ordinary '+i+'.')].join('\n\n')
describe('independently proven large-document paragraph window',()=>{
 it.each([511,512,513,519])('keeps existing global cap; only large, plain documents qualify (%i roots)',n=>{
  const source=doc(n),local=provedPlainWindow(source,5,1,2,render)
  expect(buildBlockModel(source,5,render).ok).toBe(n<=512)
  expect(!!local).toBe(n>512)
  if(!local)return
  const pick={start:1,end:local.model.source.length-1},parts=prepareInlineRows(local.model,pick)!
  const preview=planRowFormatting(local.model,parts,'bold',render,true)!,commit=planRowFormatting(local.model,parts,'bold',render)!
  expect(rebasePlainPlan(local,preview,render)).toBeUndefined()
  expect(rebasePlainPlan(local,{...commit},render)).toBeUndefined()
  const checked:string[]=[]
  const full=rebasePlainPlan(local,commit,md=>{checked.push(md);return render(md)})
  expect(full?.expectedText).toBe(source.replace('Alpha\n\nBravo','A**lpha**\n\n**Brav**o'))
  expect(checked).toEqual([full!.expectedText])
  expect(full!.start).toBe(local.offset+commit.start)
  const focus=rowSelectionAfter(commit,pick)!
  expect(full!.expectedText.slice(local.offset+focus.start,local.offset+focus.end)).toBe('lpha**\n\n**Brav')
 })
 it('rejects non-paragraph windows, unverified nearby contexts and model limits',()=>{
  const source=doc(519)
  expect(provedPlainWindow(source.replace('Before','| A | B |\n|--|--|'),0,1,2,render)).toBeUndefined()
  expect(provedPlainWindow(source.replace('Ordinary 0.','**marked outside**'),0,1,2,render)).toBeUndefined()
  expect(provedPlainWindow(source,0,0,128,render)).toBeUndefined()
  expect(provedPlainWindow(source,0,0,600,render)).toBeUndefined()
 })
 it('whole candidate cannot acquire even a single unselected changed text node',()=>{
  const s=doc(519),w=provedPlainWindow(s,3,1,2,render)!
  const rows=prepareInlineRows(w.model,{start:0,end:w.model.source.length})!
  const p=planRowFormatting(w.model,rows,'italic',render)!
  const altered=(md:string)=>render(md.replace('Ordinary 4.','Changed 4.'))
  expect(rebasePlainPlan(w,p,altered)).toBeUndefined()
 })
})
it('E014 allows toggling at preserved backwards logical offsets on its newly formatted local roots',()=>{
 const source=doc(519),original=provedPlainWindow(source,10,1,2,render)!
 const range={start:1,end:original.model.source.length-1}
 const parts=prepareInlineRows(original.model,range)!
 const format=planRowFormatting(original.model,parts,'bold',render)!
 const result=rebasePlainPlan(original,format,render)!,w=provedPlainWindow(result.expectedText,11,1,2,render)!
 const after=rowSelectionAfter(format,range)!
 const p=prepareInlineRows(w.model,after)!
 const unformat=planRowFormatting(w.model,p,'bold',render)!
 expect(rebasePlainPlan(w,unformat,render)?.expectedText).toBe(source)
})

it('refuses aggregate line-work overflow before invoking RenderJSON',()=>{
 const md=[...Array(8).fill('X'.repeat(3000)),...Array(510).fill('p')].join('\n\n')
 let calls=0
 expect(provedPlainWindow(md,0,1,2,s=>{calls++;return render(s)})).toBeUndefined()
 expect(calls).toBe(0)
})
