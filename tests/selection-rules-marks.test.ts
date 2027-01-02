import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {prepareInlineRows,planRowFormatting,rowFormattingPressed,rowFormattingComplete,rowFormattingNoop,
 rowFormattingHasTarget,rowSelectionAfter,type RowAction,type InlineRowPick} from '../editor/selection-conversion'
const req=createRequire(import.meta.url);req('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
function run(s:string,from:string,to:string,cmd:RowAction){
 const m=buildBlockModel(s,23,render);if(!m.ok)throw Error(m.reason)
 const a=s.indexOf(from),b=s.lastIndexOf(to)+to.length
 const parts=prepareInlineRows(m.model,{start:a,end:b})
 if(!parts)throw Error('missing witness for '+s)
 const full=planRowFormatting(m.model,parts,cmd,render),preview=planRowFormatting(m.model,parts,cmd,render,true)
 expect(preview?.expectedText).toBe(full?.expectedText)
 return {parts,full,after:full&&rowSelectionAfter(full,{start:a,end:b}),source:s}
}
describe('new segmented inline rules',()=>{
 it('skips headings and wraps complete inline code, preserves raw gap and unrelated suffix',()=>{
  const src='## Chapter\n\n\nNormal one\n\n- [ ] task\n- code `inside` then\n\nUnselected **mark**'
  const {full}=run(src,'Chapter','then','bold')
  expect(full?.expectedText).toBe('## Chapter\n\n\n**Normal one**\n\n- [ ] **task**\n- **code `inside` then**\n\nUnselected **mark**')
 })
 it('skips only a completely witnessed intervening fence, preserves its source and AST',()=>{
  const s='Alpha\n\n~~~txt\ncode **literal**\n~~~\n\nBravo',m=buildBlockModel(s,10,render)
  if(!m.ok)throw Error(m.reason)
  const picks:InlineRowPick[]=[{index:0,item:-1,start:1,end:5,observed:'Alpha'},{index:2,item:-1,start:0,end:4,observed:'Bravo'}]
  const expected='A**lpha**\n\n~~~txt\ncode **literal**\n~~~\n\n**Brav**o'
  expect(prepareInlineRows(m.model,picks)).toBeUndefined()
  expect(prepareInlineRows(m.model,picks,undefined,new Set([0,1]))).toBeUndefined()
  expect(prepareInlineRows(m.model,picks,undefined,new Set([1,2]))).toBeUndefined()
  expect(prepareInlineRows(m.model,picks,undefined,new Set([1,99]))).toBeUndefined()
  const rich=prepareInlineRows(m.model,picks,undefined,new Set([1]))
  expect(rich&&planRowFormatting(m.model,rich,'bold',render)?.expectedText).toBe(expected)
  const source=prepareInlineRows(m.model,{start:s.indexOf('lpha'),end:s.indexOf('Brav')+4})
  expect(source&&planRowFormatting(m.model,source,'bold',render)?.expectedText).toBe(expected)
  expect(prepareInlineRows(m.model,{start:s.indexOf('code'),end:s.length})).toBeUndefined()
  expect(prepareInlineRows(m.model,{start:0,end:s.indexOf('literal')+2})).toBeUndefined()
  const other=buildBlockModel('Alpha\n\n---\n\nBravo',10,render)
  expect(other.ok&&prepareInlineRows(other.model,picks,undefined,new Set([1]))).toBeUndefined()
 })
 it('single heading still permits formatting',()=>{
  expect(run('## Chapter','Chapter','Chapter','italic').full?.expectedText).toBe('## *Chapter*')
 })
 it.each([
  ['bold','**Alpha and Brav**o'],
  ['italic','**A*lpha*** *and Brav*o'],
  ['strike','**A**~~**lpha** and Brav~~o']
 ] as const)('keeps exact mixed selection across existing mark: %s',(cmd,expected)=>{
  const s='**Alpha** and Bravo'
  const result=run(s,'lpha','Brav',cmd)
  expect(result.full?.expectedText).toBe(expected)
  expect(result.after).toBeTruthy()
  // Repeat through the proved source selection: the target is now active,
  // including when the only mark-neutral glyph is a real separator seam.
  const m=buildBlockModel(expected,24,render);if(!m.ok)throw Error(m.reason)
  const parts=prepareInlineRows(m.model,[{index:0,item:-1,start:1,end:14,observed:'Alpha and Bravo'}])
  expect(parts&&rowFormattingPressed(parts,cmd)).toBe(true)
 })
 it.each([
  ['bold','Go [A**lpha**](url) **and Brav**o'],
  ['italic','Go [A*lpha*](url) *and Brav*o'],
  ['strike','Go [A~~lpha~~](url) ~~and Brav~~o']
 ] as const)('handles a crossing link and ordinary text without changing address or bytes: %s',(cmd,expected)=>{
  const result=run('Go [Alpha](url) and Bravo','lpha','Brav',cmd)
  expect(result.full?.expectedText).toBe(expected)
 })
 it.each(['\u00a0','\t'])('does not use the ASCII separator exception for %j',(gap)=>{
  const source='**Alpha**'+gap+'and Bravo',m=buildBlockModel(source,9,render);if(!m.ok)throw Error(m.reason)
  const rows=prepareInlineRows(m.model,{start:source.indexOf('lpha'),end:source.indexOf('Brav')+4})
  // If the engine cannot represent the exact selected mark over the special
  // whitespace, the model refuses it; it must not omit that mark as a seam.
  expect(rows&&planRowFormatting(m.model,rows,'italic',render)).toBeUndefined()
 })
 it('handles a long contiguous ordinary separator as one seam without modifying its bytes',()=>{
  const gap=' '.repeat(4000),s='**Alpha**'+gap+'and Bravo'
  expect(buildBlockModel('**Alpha**'+' '.repeat(4096)+'and Bravo',9,render)).toMatchObject({ok:false,reason:'lineBudget'})
  const result=run(s,'lpha','Brav','italic')
  expect(result.full?.expectedText).toBe('**A*lpha***'+gap+'*and Brav*o')
 })
 it('preserves target and non-target marks when formatting a partial link',()=>{
  const {full}=run('See [abcd](https://x.com) after','bc','bc','bold')
  expect(full?.expectedText).toBe('See [a**bc**d](https://x.com) after')
 })
 it('partially clears link labels without clearing untouched address',()=>{
  const src='See [abcd](https://x.com) after'
  const {full}=run(src,'bc','bc','clear')
  expect(full?.expectedText).toBe('See [a](https://x.com)bc[d](https://x.com) after')
 })
 it('preserves code during partial clear and uses no-op when code alone selected',()=>{
  const src='**left** `literal` ~~right~~'
  expect(run(src,'left','right','clear').full?.expectedText).toBe('left `literal` right')
  const code=run(src,'itera','itera','clear')
  expect(code.full).toBeUndefined();expect(rowFormattingNoop(code.parts,'clear')).toBe(true)
  expect(rowFormattingHasTarget(code.parts,'bold')).toBe(false)
 })
 it('adds target to unmarked complete code when ordinary runs are already marked',()=>{
  const src='**left** `literal` **right**'
  const result=run(src,'left','right','bold')
  expect(rowFormattingPressed(result.parts,'bold')).toBe(false)
  expect(result.full?.expectedText).toBe('**left `literal` right**')
 })
 it('preserves a selected NBSP in source-backed row when an independently validated alias is supplied',()=>{
  const src='A\u00a0B tail',m=buildBlockModel(src,3,render);if(!m.ok)throw Error(m.reason)
  const pick:InlineRowPick[]=[{index:0,item:-1,start:0,end:3,observed:'A B tail'}]
  expect(prepareInlineRows(m.model,pick)).toBeUndefined()
  const parts=prepareInlineRows(m.model,pick,(raw,observed)=>raw==='A\u00a0B tail'&&observed==='A B tail')
  expect(parts&&planRowFormatting(m.model,parts,'bold',render)?.expectedText).toBe('**A\u00a0B** tail')
 })
 it('ordinary plain text clear is a genuine no-op',()=>{
  const result=run('Unmarked words','marked','word','clear')
  expect(result.full).toBeUndefined();expect(rowFormattingNoop(result.parts,'clear')).toBe(true)
  expect(rowFormattingComplete(result.parts)).toBe(false)
 })
 it('uses ordered source positions for nested quote and duplicate labels',()=>{
  const src='> same\n>\n> > same\n\nBody'
  const m=buildBlockModel(src,4,render);if(!m.ok)throw Error(m.reason)
  const p:InlineRowPick[]=[{index:0,item:-1,path:[1,0],start:0,end:4,observed:'same'},{index:1,item:-1,start:0,end:4,observed:'Body'}]
  const rows=prepareInlineRows(m.model,p)
  expect(rows).toBeTruthy()
  expect(rows&&planRowFormatting(m.model,rows,'italic',render)?.expectedText).toBe('> same\n>\n> > *same*\n\n*Body*')
 })
 it('refuses cuts through destination and markup delimiters',()=>{
  for(const [src,begin] of [['See [abcd](https://x.com) after','x.com'],['See **bold** after','*bold']]){
   const m=buildBlockModel(src,5,render);if(!m.ok)throw Error(m.reason)
   expect(prepareInlineRows(m.model,{start:src.indexOf(begin),end:src.length})).toBeUndefined()
  }
 })
})
