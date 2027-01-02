import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel,type BlockModel} from '../editor/block-model'
import {prepareInlineRows,planRowFormatting,rowFormattingHasTarget,rowFormattingNoop,rowFormattingPartialClearAllowed,rowFormattingSelectedRows,rowFormattingComplete,rowSelectionAfter,type InlineRowPick,type Pick} from '../editor/selection-conversion'

createRequire(import.meta.url)('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
const slash=String.fromCharCode(92),tick=String.fromCharCode(96)
function model(source:string):BlockModel{
 const m=buildBlockModel(source,47,render);if(!m.ok)throw Error(m.reason)
 return m.model
}
function prep(m:BlockModel,pick:Pick|InlineRowPick[],continuations=false,escapes=false){
 return prepareInlineRows(m,pick,undefined,undefined,continuations,escapes)
}
function clearBoth(m:BlockModel,parts:NonNullable<ReturnType<typeof prepareInlineRows>>,want:string){
 expect(rowFormattingPartialClearAllowed(parts)).toBe(true)
 expect(rowFormattingHasTarget(parts,'clear')).toBe(true)
 expect(rowFormattingNoop(parts,'clear')).toBe(false)
 expect(rowFormattingSelectedRows(parts)).toBeUndefined()
 expect(rowFormattingComplete(parts)).toBe(false)
 const a=planRowFormatting(m,parts,'clear',render,true),b=planRowFormatting(m,parts,'clear',render)
 expect(a?.expectedText).toBe(want);expect(b?.expectedText).toBe(want)
 expect(a).toMatchObject({start:b!.start,end:b!.end,replacement:b!.replacement})
 return b!
}

describe('complete enhanced source proof but genuinely partial continuation Clear (N12/I07)',()=>{
 it('clears just the selected continuation and keeps the escaped atom, item and source LF',()=>{
  const source='- AA\n  **BB** '+slash+'*\n- CC',want='- AA\n  BB '+slash+'*\n- CC'
  const m=model(source),p={start:9,end:20}
  expect(prepareInlineRows(m,p)).toBeUndefined()
  const parts=prep(m,p,true,true);expect(parts).toBeDefined()
  const full=clearBoth(m,parts!,want)
  const after=rowSelectionAfter(full,p)!
  expect(want.slice(after.start,after.end)).toBe('BB '+slash+'*\n- C')
  const rich:InlineRowPick[]=[
   {index:0,item:0,paragraphOrdinal:0,paragraphCount:1,start:2,end:6,observed:'AABB *',
    observedLF:'AA\nBB *',observedBreaks:'S',startLF:3,endLF:7,observedEscapes:[{at:5,char:'*'}]},
   {index:0,item:1,paragraphOrdinal:0,paragraphCount:1,start:0,end:1,observed:'CC',observedEscapes:[]},
  ]
  clearBoth(m,prep(m,rich,true,true)!,want)
 })
 it('keeps physically separate before and after marks on one continuation paragraph',()=>{
  const source='- **AA**\n  **BB**\n- CC',want='- **A**A\n  B**B**\n- CC',m=model(source),p={start:5,end:14}
  const full=clearBoth(m,prep(m,p,true)!,want)
  const after=rowSelectionAfter(full,p)!
  expect(want.slice(after.start,after.end)).toBe('A\n  B')
  const rich:InlineRowPick[]=[
   {index:0,item:0,paragraphOrdinal:0,paragraphCount:1,start:1,end:3,observed:'AABB',
    observedLF:'AA\nBB',observedBreaks:'S',startLF:1,endLF:4}
  ]
  clearBoth(m,prep(m,rich,true)!,want)
 })
 it('requires an actual source boundary and keeps explicit hard-break bytes',()=>{
  const source='- **AA**'+slash+'\n  **BB**',m=model(source),p={start:4,end:15}
  clearBoth(m,prep(m,p,true)!,'- AA'+slash+'\n  B**B**')
  expect(prep(m,{start:11,end:15},true)).toBeUndefined()
  const unsupported='- **AA**  \n  **BB**'
  expect(prep(model(unsupported),{start:4,end:unsupported.lastIndexOf('BB')+1},true)).toBeUndefined()
 })
 it('allows a true no-op only for the partial level, never a whole owner',()=>{
  const source='- AA\n  BB\n- CC',m=model(source)
  const partial=prep(m,{start:3,end:8},true)!
  expect(rowFormattingPartialClearAllowed(partial)).toBe(true)
  expect(rowFormattingNoop(partial,'clear')).toBe(true)
  expect(planRowFormatting(m,partial,'clear',render,true)).toBeUndefined()
  const whole=prep(m,{start:2,end:9},true)!
  expect(rowFormattingPartialClearAllowed(whole)).toBe(false)
  expect(rowFormattingNoop(whole,'clear')).toBe(false)
  expect(planRowFormatting(m,whole,'clear',render)).toBeUndefined()
  const all=prep(m,{start:2,end:source.length},true)!
  expect(rowFormattingPartialClearAllowed(all)).toBe(false)
 })
 it('rejects a tampered candidate break or escaped atom at both stages',()=>{
  const source='- AA\n  **BB** '+slash+'*\n- CC',m=model(source),parts=prep(m,{start:9,end:20},true,true)!
  for(const type of ['NodeSoftBreak','NodeBackslashContent']){
   const forged=(source:string)=>{
    const ast=JSON.parse(render(source))
    function walk(n:{Type:string;Data?:string;Children?:unknown[]}){
     if(n.Type===type)n.Data='!'
     else n.Children?.forEach(v=>walk(v as typeof n))
    }
    walk(ast);return JSON.stringify(ast)
   }
   expect(planRowFormatting(m,parts,'clear',forged,true)).toBeUndefined()
   expect(planRowFormatting(m,parts,'clear',forged)).toBeUndefined()
  }
 })
})

describe('enhanced one-line escaped atom Clear (partial only)',()=>{
 it.each(['**','*','~~'])('clears precisely %s on the selected text and preserves an unrelated escape',marker=>{
  const source='- '+marker+'Alpha'+marker+' '+slash+'* tail',m=model(source)
  const start=source.indexOf('Alpha')+1,end=source.indexOf('Alpha')+5
  clearBoth(m,prep(m,{start,end},false,true)!,'- '+marker+'A'+marker+'lpha '+slash+'* tail')
  expect(prep(m,{start:source.indexOf(slash),end:source.indexOf(slash)+1},false,true)).toBeUndefined()
 })
 it('keeps the destination and precisely the two remaining unselected link fragments',()=>{
  const source='- [Alpha](u) '+slash+'* tail',m=model(source)
  clearBoth(m,prep(m,{start:4,end:7},false,true)!,'- [A](u)lph[a](u) '+slash+'* tail')
 })
 it('clears an intact unlinked code atom but leaves the code and separator bytes unchanged',()=>{
  const code=tick+'code'+tick,source='- Prefix **'+code+'** '+slash+'* tail',m=model(source)
  clearBoth(m,prep(m,{start:12,end:16},false,true)!,'- Prefix '+code+' '+slash+'* tail')
  const partial=prep(m,{start:13,end:15},false,true)!
  expect(rowFormattingPartialClearAllowed(partial)).toBe(true)
  expect(rowFormattingNoop(partial,'clear')).toBe(true)
  expect(planRowFormatting(m,partial,'clear',render)).toBeUndefined()
 })
 it('keeps the not-yet-proved removal of an outer mark from linked code disabled without blocking unrelated text',()=>{
  const source='- **[A '+tick+'x'+tick+' B](u)** '+slash+'* tail',m=model(source),p=prep(m,{start:8,end:9},false,true)!
  expect(p).toBeDefined()
  expect(rowFormattingPartialClearAllowed(p)).toBe(false)
  expect(rowFormattingNoop(p,'clear')).toBe(false)
  expect(planRowFormatting(m,p,'clear',render,true)).toBeUndefined()
  expect(planRowFormatting(m,p,'clear',render)).toBeUndefined()
  const safe='- **Alpha** ['+tick+'x'+tick+'](u) '+slash+'* tail',q=model(safe)
  clearBoth(q,prep(q,{start:5,end:9},false,true)!,'- **A**lpha ['+tick+'x'+tick+'](u) '+slash+'* tail')
 })
 it('does not use the old strike-only fallback on a new enhanced request',()=>{
  const code=tick+'code'+tick,source='- **bold ~~'+code+'~~ text** '+slash+'* tail',m=model(source)
  const a=source.indexOf('code'),p=prep(m,{start:a,end:a+4},false,true)!
  expect(rowFormattingPartialClearAllowed(p)).toBe(true)
  const first=planRowFormatting(m,p,'clear',render,true),full=planRowFormatting(m,p,'clear',render)
  expect(first?.expectedText).toBe(full?.expectedText)
  if(full)expect(full.expectedText).toContain(' '+code+' ') // code is unchanged
  expect(full?.expectedText).not.toBe('- **bold '+code+' text** '+slash+'* tail') // old compatibility kept outer strong
 })
 it('never grants partial Clear to the new frozen-sibling-only path',()=>{
  const source='- [z](u "t")\n- **AA**\n- BB',m=model(source),start=source.indexOf('AA')+1
  const p=prepareInlineRows(m,{start,end:source.length},undefined,undefined,false,false,true)!
  expect(p).toBeDefined()
  expect(rowFormattingPartialClearAllowed(p)).toBe(false)
  expect(rowFormattingNoop(p,'clear')).toBe(false)
  expect(planRowFormatting(m,p,'clear',render)).toBeUndefined()
 })
})
