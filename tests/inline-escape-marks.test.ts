import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {prepareInlineRows,planRowFormatting,rowSelectionAfter,rowFormattingPressed,rowFormattingNoop,rowFormattingSelectedRows,type RowAction,type InlineRowPick} from '../editor/selection-conversion'
const req=createRequire(import.meta.url);req('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
const slash=String.fromCharCode(92),tick=String.fromCharCode(96)
const body=tick+'today='+slash+tick+'date +%F'+slash+tick+' tail'
const source='- Before\n- '+body+'\n- After'
const visible='today='+slash+'date +%F'+tick+' tail'
const atoms=(s:string):unknown[]=>{
 const work=(n:{Type:string;Children?:any[]}):unknown[]=>n.Type==='NodeBackslash'||n.Type==='NodeCodeSpan'?[n]:(n.Children??[]).flatMap(work)
 return work(JSON.parse(render(s)))
}
const model=(s:string)=>{const m=buildBlockModel(s,7,render);if(!m.ok)throw Error(m.reason);return m.model}
const markNames=['bold','italic','strike'] as const
describe('exact escaped inline atom marks',()=>{
 for(const [i,action] of markNames.entries())it(action+' keeps code and escape atom bytes across items and toggles exactly',()=>{
  const m=model(source),pick={start:2,end:source.length},marker=['**','*','~~'][i]
  expect(prepareInlineRows(m,pick)).toBeUndefined()
  const parts=prepareInlineRows(m,pick,undefined,undefined,false,true);expect(parts).toBeDefined()
  if(!parts)throw Error('missing escape proof')
  expect(rowFormattingSelectedRows(parts)).toBeUndefined()
  expect(rowFormattingNoop(parts,'clear')).toBe(false)
  expect(planRowFormatting(m,parts,'clear',render)).toBeUndefined()
  const full=planRowFormatting(m,parts,action,render),preview=planRowFormatting(m,parts,action,render,true)
  expect(full?.expectedText).toBe(['Before',body,'After'].map(x=>'- '+marker+x+marker).join('\n'))
  expect(preview?.expectedText).toBe(full?.expectedText)
  expect(atoms(full!.expectedText)).toEqual(atoms(source))
  const p=rowSelectionAfter(full!,pick);expect(p).toBeDefined()
  const next=model(full!.expectedText),again=prepareInlineRows(next,p!,undefined,undefined,false,true)
  expect(again&&rowFormattingPressed(again,action)).toBe(true)
  expect(again&&planRowFormatting(next,again,action,render)?.expectedText).toBe(source)
 })
 it('rejects forged glyph coordinates and source-only syntax fragments',()=>{
  const m=model(source),at=visible.indexOf(tick),p:InlineRowPick={index:0,item:1,start:0,end:visible.length,observed:visible,observedEscapes:[{at,char:tick}]}
  const parts=prepareInlineRows(m,[p],undefined,undefined,false,true)
  expect(parts&&planRowFormatting(m,parts,'bold',render)?.expectedText).toBe(source.replace(body,'**'+body+'**'))
  expect(prepareInlineRows(m,[{...p,observedEscapes:[{at:at-1,char:tick}]}],undefined,undefined,false,true)).toBeUndefined()
  expect(prepareInlineRows(m,[{...p,observedEscapes:undefined}],undefined,undefined,false,true)).toBeUndefined()
  const real=source.lastIndexOf(slash+tick)
  expect(prepareInlineRows(m,{start:real,end:real+1},undefined,undefined,false,true)).toBeUndefined()
 })
 it('combines escaped glyphs with canonical continuation proof without losing source LF',()=>{
  const raw='- First '+slash+'*\n  continuation\n- End',m=model(raw)
  const parts=prepareInlineRows(m,{start:2,end:raw.length},undefined,undefined,true,true)
  expect(parts&&planRowFormatting(m,parts,'bold',render)?.expectedText).toBe('- **First '+slash+'***\n  **continuation**\n- **End**')
 })
})
