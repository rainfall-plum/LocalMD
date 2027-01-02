import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel,blockWitnesses,type BlockModel} from '../editor/block-model'
import {prepareInlineRows,planRowFormatting,rowFormattingHasTarget,rowFormattingSelectedRows,rowSelectionAfter,type InlineRowPick,type RowAction,type Pick} from '../editor/selection-conversion'
import {sourceInlineUnitAllowed} from '../editor/selection-inline-unit'
import {tableSlots} from '../editor/selection-table-slots'

createRequire(import.meta.url)('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
function model(source:string):BlockModel{
 const m=buildBlockModel(source,31,render)
 if(!m.ok)throw Error(m.reason)
 return m.model
}
const ops=[['bold','**'],['italic','*'],['strike','~~']] as const
const around=(text:string,marker:string)=>marker+text+marker
const span=(source:string,first:string,last:string):Pick=>({start:source.indexOf(first),end:source.lastIndexOf(last)+last.length})
const narrow=(m:BlockModel,p:Pick|InlineRowPick[])=>prepareInlineRows(m,p,undefined,undefined,false,false,true)
const extended=(m:BlockModel,p:Pick|InlineRowPick[])=>prepareInlineRows(m,p,undefined,undefined,true)
function expectBoth(m:BlockModel,parts:NonNullable<ReturnType<typeof prepareInlineRows>>,action:RowAction,want:string){
 const preview=planRowFormatting(m,parts,action,render,true),full=planRowFormatting(m,parts,action,render)
 expect(preview?.expectedText).toBe(want)
 expect(full?.expectedText).toBe(want)
 expect(preview).toMatchObject({start:full!.start,end:full!.end,replacement:full!.replacement})
 return full!
}

describe('continuation root-window table Data replay (N06)',()=>{
 const raw='- AA\n  BB\n\n| X | Y |\n| --- | --- |\n| CC | DD |'
 const rawPick=span(raw,'AA','CC')
 const pick:InlineRowPick[]=[
  {index:0,item:0,start:0,end:4,observed:'AABB',paragraphOrdinal:0,paragraphCount:1,
   observedLF:'AA\nBB',observedBreaks:'S',startLF:0,endLF:5},
  {index:1,item:-1,cell:{row:0,column:0},start:0,end:1,observed:'X'},
  {index:1,item:-1,cell:{row:0,column:1},start:0,end:1,observed:'Y'},
  {index:1,item:-1,cell:{row:1,column:0},start:0,end:2,observed:'CC'},
 ]
 it.each(ops)('shares the same table patch in actual-root preview and commit, %s',(op,mark)=>{
  const want='- '+around('AA',mark)+'\n  '+around('BB',mark)+'\n\n| '+around('X',mark)+' | '+around('Y',mark)+' |\n| --- | --- |\n| '+around('CC',mark)+' | DD |'
  const m=model(raw)
  expect(prepareInlineRows(m,rawPick)).toBeUndefined()
  const full=expectBoth(m,extended(m,rawPick)!,op,want)
  expectBoth(m,extended(m,pick)!,op,want)
  const after=rowSelectionAfter(full,rawPick)!
  // Exact source-owner boundaries retain their boundary delimiters; the
  // source-mode caller stores direction separately from these ordered offsets.
  expect(after).toEqual({start:2,end:want.indexOf(' | DD |')})
 })
 it('distinguishes addition with already-marked selected cells from all-marked removal',()=>{
  const before='- AA\n  BB\n\n| **X** | **Y** |\n| --- | --- |\n| **CC** | DD |'
  const all='- **AA**\n  **BB**\n\n| **X** | **Y** |\n| --- | --- |\n| **CC** | DD |'
  const m=model(before);expectBoth(m,extended(m,span(before,'AA','CC'))!,'bold',all)
  const n=model(all);expectBoth(n,extended(n,span(all,'AA','CC'))!,'bold',raw)
 })
 it('does not accept a forged Data field, cell alignment or row shape',()=>{
  for(const alter of ['data','alignment','shape'] as const){
   const m=model(raw),parts=extended(m,rawPick)!
   const forged=(source:string)=>{
    const ast=JSON.parse(render(source)),table=ast.Children.find((n:{Type:string})=>n.Type==='NodeTable')
    if(alter==='data')table.Data=table.Data.replace(' DD ',' forged ')
    else if(alter==='alignment')table.Children[1].Children[1].TableCellAlign=1
    else table.Children[1].Children.pop()
    return JSON.stringify(ast)
   }
   expect(planRowFormatting(m,parts,'bold',forged,true)).toBeUndefined()
   expect(planRowFormatting(m,parts,'bold',forged)).toBeUndefined()
  }
 })
 it('keeps the independent full-document line-work budget after a successful local preview',()=>{
  const body='- AA\n  BB\n\n| X | Y |\n| --- | --- |\n| '+'C'.repeat(142)+' | DD |'
  const source=body+'\n\n~'+'~~\n'+'a'.repeat(4095)+'\n'+'b'.repeat(4094)+'\n~~~'
  const m=model(source),parts=extended(m,{start:2,end:body.indexOf('C'.repeat(142))+142})
  expect(parts).toBeDefined()
  expect(planRowFormatting(m,parts!,'bold',render,true)).toBeDefined()
  expect(planRowFormatting(m,parts!,'bold',render)).toBeUndefined()
 })
})

describe('narrow unselected one-line list siblings (I01/N11)',()=>{
 const opaque=['[z](u "t")','&amp;','\x60\x60 \x60x\x60 \x60\x60']
 it.each(opaque)('freezes only an exactly positioned and unselected sibling %s',value=>{
  const raw='- '+value+'\n- AA\n- BB\n- '+value
  const m=model(raw),p=span(raw,'AA','BB')
  expect(prepareInlineRows(m,p)).toBeUndefined()
  const parts=narrow(m,p);expect(parts).toBeDefined()
  for(const [op,mark] of ops){
   expectBoth(m,parts!,op,'- '+value+'\n- '+around('AA',mark)+'\n- '+around('BB',mark)+'\n- '+value)
  }
  expect(rowFormattingHasTarget(parts!,'clear')).toBe(false)
  expect(rowFormattingSelectedRows(parts!)).toBeUndefined()
  expect(planRowFormatting(m,parts!,'clear',render)).toBeUndefined()
  expect(sourceInlineUnitAllowed(m,p.start,p.start+2,'link')).toBe(false)
 })
 it('does not silently omit an unknown row inside a source or rich target',()=>{
  const raw='- AA\n- [z](u "t")\n- BB',m=model(raw)
  expect(narrow(m,span(raw,'AA','BB'))).toBeUndefined()
  expect(narrow(m,[{index:0,item:0,start:0,end:2,observed:'AA'},{index:0,item:2,start:0,end:2,observed:'BB'}])).toBeUndefined()
  expect(narrow(m,{start:raw.indexOf('- [z]'),end:raw.length})).toBeUndefined()
 })
 it('does not freeze a complex multiline sibling by its first-line spelling',()=>{
  const raw='- [z](u "t")\n  continued\n- AA\n- BB',m=model(raw)
  expect(narrow(m,span(raw,'AA','BB'))).toBeUndefined()
 })
})

describe('narrow exact pipe-free code slots in rectangular GFM tables (I02)',()=>{
 const code='\x60x\x60'
 const raw='| '+code+' | Head |\n| --- | ---: |\n| AA | BB |'
 it.each(ops)('retains an unselected code header, table padding and alignment, %s',(op,mark)=>{
  const want=raw.replace('AA',around('AA',mark)).replace('BB',around('BB',mark))
  const m=model(raw),p=span(raw,'AA','BB')
  expect(tableSlots(blockWitnesses(m)![0],raw)).toBeUndefined()
  expect(tableSlots(blockWitnesses(m)![0],raw,true)?.length).toBe(4)
  expect(prepareInlineRows(m,p)).toBeUndefined()
  expectBoth(m,narrow(m,p)!,op,want)
  expectBoth(m,narrow(m,[
   {index:0,item:-1,cell:{row:1,column:0},start:0,end:2,observed:'AA'},
   {index:0,item:-1,cell:{row:1,column:1},start:0,end:2,observed:'BB'},
  ])!,op,want)
  expect(sourceInlineUnitAllowed(m,p.start,p.start+2,'link')).toBe(false)
 })
 it('keeps whole code as an immutable atom in the same narrow table proof',()=>{
  const m=model(raw),p={start:raw.indexOf(code)+1,end:raw.indexOf(code)+2}
  expectBoth(m,narrow(m,p)!,'bold',raw.replace(code,'**'+code+'**'))
  const mid=raw.replace(code,'\x60xyz\x60'),q=model(mid)
  const partial=narrow(q,{start:mid.indexOf('xyz')+1,end:mid.indexOf('xyz')+2})!
  expect(rowFormattingHasTarget(partial,'bold')).toBe(false)
  expect(planRowFormatting(q,partial,'bold',render)).toBeUndefined()
 })
 it.each(['\x60x|y\x60','\x60x\\|y\x60','literal \x60','\x60x\ty\x60'])('does not open ambiguous or noncanonical code slots %s',head=>{
  const source='| '+head+' | Head |\n| --- | ---: |\n| AA | BB |'
  const result=buildBlockModel(source,31,render)
  if(result.ok)expect(narrow(result.model,span(source,'AA','BB'))).toBeUndefined()
 })
})
