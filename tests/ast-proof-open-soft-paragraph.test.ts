import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel,type BlockModel} from '../editor/block-model'
import {prepareInlineRows,planRowFormatting,rowFormattingComplete,rowFormattingHasTarget,rowFormattingPartialClearAllowed,rowFormattingNoop,rowFormattingPressed,rowFormattingSelectedRows,rowSelectionAfter,type InlineRowPick,type Pick,type RowAction} from '../editor/selection-conversion'
import {sourceInlineUnitAllowed} from '../editor/selection-inline-unit'

createRequire(import.meta.url)('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
const tick=String.fromCharCode(96)
function model(source:string):BlockModel{
 const m=buildBlockModel(source,53,render)
 if(!m.ok)throw Error(m.reason)
 return m.model
}
function soft(m:BlockModel,p:Pick|InlineRowPick[]){
 return prepareInlineRows(m,p,undefined,undefined,true)
}
const ops=[['bold','**'],['italic','*'],['strike','~~']] as const
const wrap=(s:string,marker:string)=>marker+s+marker
function both(m:BlockModel,parts:NonNullable<ReturnType<typeof prepareInlineRows>>,op:RowAction,want:string){
 expect(parts).toBeDefined()
 expect(rowFormattingSelectedRows(parts)).toBeUndefined()
 expect(rowFormattingComplete(parts)).toBe(false)
 expect(rowFormattingPartialClearAllowed(parts)).toBe(false)
 expect(rowFormattingNoop(parts,'clear')).toBe(false)
 expect(planRowFormatting(m,parts,'clear',render)).toBeUndefined()
 const preview=planRowFormatting(m,parts,op,render,true),full=planRowFormatting(m,parts,op,render)
 expect(preview?.expectedText).toBe(want);expect(full?.expectedText).toBe(want)
 expect(preview).toMatchObject({start:full!.start,end:full!.end,replacement:full!.replacement})
 return full!
}
describe('direct soft LF in one ordinary paragraph or explicit quote label',()=>{
 it.each(ops)('uses AST physical segments of one ordinary paragraph, %s',(op,marker)=>{
  const source='AA\nBB',m=model(source),p={start:0,end:source.length}
  expect(prepareInlineRows(m,p)).toBeUndefined()
  const want=wrap('AA',marker)+'\n'+wrap('BB',marker)
  const plan=both(m,soft(m,p)!,op,want)
  expect(rowSelectionAfter(plan,p)).toEqual({start:0,end:want.length})
  both(m,soft(m,[{index:0,item:-1,start:0,end:4,observed:'AABB',observedLF:'AA\nBB',observedBreaks:'S',startLF:0,endLF:5}])!,op,want)
 })
 it.each(ops)('preserves each exact explicit quote prefix, %s',(op,marker)=>{
  for(const prefix of ['> ','> > ']){
   const source=prefix+'AA\n'+prefix+'BB',m=model(source),p={start:prefix.length,end:source.length}
   const want=prefix+wrap('AA',marker)+'\n'+prefix+wrap('BB',marker)
   expect(prepareInlineRows(m,p)).toBeUndefined()
   both(m,soft(m,p)!,op,want)
   const path=prefix==='> '?[0]:[0,0]
   both(m,soft(m,[{index:0,item:-1,path,start:0,end:4,observed:'AABB',observedLF:'AA\nBB',observedBreaks:'S',startLF:0,endLF:5}])!,op,want)
  }
 })
 it('formats multiple genuine owners but leaves a distinct trailing root and separate quote paragraph alone',()=>{
  const source='AA\nBB\n\n> CC\n> DD\n>\n> EE\n\nTail',m=model(source),p={start:0,end:source.indexOf('DD')+2}
  const want='**AA**\n**BB**\n\n> **CC**\n> **DD**\n>\n> EE\n\nTail'
  both(m,soft(m,p)!,'bold',want)
 })
 it('restores partial endpoint offsets and toggles a fully marked continuation once',()=>{
  const source='AA\nBB',m=model(source),p={start:1,end:4},want='A**A**\n**B**B'
  const full=both(m,soft(m,p)!,'bold',want)
  const picked=rowSelectionAfter(full,p)!
  expect(want.slice(picked.start,picked.end)).toBe('A**\n**B')
  const marked='**AA**\n**BB**',n=model(marked),s=soft(n,{start:2,end:marked.lastIndexOf('BB')+2})!
  expect(rowFormattingPressed(s,'bold')).toBe(true)
  both(n,s,'bold',source)
 })
 it('allows whole code as an unchanged atom but keeps partial code and native auxiliary conversion closed',()=>{
  const code=tick+'code'+tick,source='AA '+code+'\nBB',m=model(source)
  both(m,soft(m,{start:0,end:source.length})!,'bold','**AA '+code+'**\n**BB**')
  const partial=soft(m,{start:source.indexOf('code')+1,end:source.indexOf('code')+3})!
  expect(rowFormattingHasTarget(partial,'bold')).toBe(false)
  expect(planRowFormatting(m,partial,'bold',render)).toBeUndefined()
  expect(sourceInlineUnitAllowed(m,0,2,'link')).toBe(false)
 })
 it('freezes an unselected physical link-bearing segment but does not expand unproved link-instance editing',()=>{
  const source='[Alpha](u)\nBB',m=model(source)
  both(m,soft(m,{start:source.indexOf('BB'),end:source.length})!,'bold','[Alpha](u)\n**BB**')
  const changed=soft(m,{start:1,end:source.length})!
  expect(changed).toBeDefined()
  expect(planRowFormatting(m,changed,'bold',render,true)).toBeUndefined()
  expect(planRowFormatting(m,changed,'bold',render)).toBeUndefined()
 })
 it('does not treat a partial ordinary paragraph as newly authorized Clear',()=>{
  const source='**AA**\nBB',m=model(source),p=soft(m,{start:3,end:4})!
  expect(p).toBeDefined()
  expect(rowFormattingPartialClearAllowed(p)).toBe(false)
  expect(rowFormattingNoop(p,'clear')).toBe(false)
  expect(planRowFormatting(m,p,'clear',render)).toBeUndefined()
 })
 it('rejects missing/forged LF observations and endpoints lying inside quote prefix syntax',()=>{
  const m=model('AA\nBB'),p:InlineRowPick={index:0,item:-1,start:0,end:4,observed:'AABB',observedLF:'AA\nBB',observedBreaks:'S',startLF:0,endLF:5}
  expect(soft(m,[{...p,observedLF:'AABB'}])).toBeUndefined()
  expect(soft(m,[{...p,observedBreaks:'H'}])).toBeUndefined()
  expect(soft(m,[{...p,endLF:4}])).toBeUndefined()
  expect(soft(m,[{...p,observedLF:undefined}])).toBeUndefined()
  expect(soft(model('> AA\n> BB'),{start:6,end:9})).toBeUndefined()
 })
 it.each(['AA\\\nBB','AA  \nBB','AA \nBB','**AA\nBB**','> AA\nBB','> AA\n>BB','>  AA\n>  BB'])('does not widen ambiguous/hard/lazy/nested-mark LF: %s',source=>{
  const r=buildBlockModel(source,53,render)
  if(r.ok)expect(soft(r.model,{start:source.indexOf('AA'),end:source.length})).toBeUndefined()
 })
 it('does not accept a tampered soft-break field even if all visible text is the same',()=>{
  const m=model('AA\nBB'),p=soft(m,{start:0,end:5})!
  const forged=(source:string)=>{
   const ast=JSON.parse(render(source))
   function walk(n:{Type:string;Data?:string;Children?:unknown[]}){
    if(n.Type==='NodeSoftBreak')n.Data='!'
    else n.Children?.forEach(v=>walk(v as typeof n))
   }
   walk(ast);return JSON.stringify(ast)
  }
  expect(planRowFormatting(m,p,'bold',forged,true)).toBeUndefined()
  expect(planRowFormatting(m,p,'bold',forged)).toBeUndefined()
 })
})
