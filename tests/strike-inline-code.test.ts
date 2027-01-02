import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {prepareInlineRows,planRowFormatting,rowFormattingPressed,rowFormattingHasTarget,rowFormattingNoop,type InlineRowPick,type RowAction} from '../editor/selection-conversion'
createRequire(import.meta.url)('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New(),render=(s:string)=>lute.RenderJSON(s)
function witness(s:string,pick:{start:number;end:number}|InlineRowPick[]){const m=buildBlockModel(s,19,render);if(!m.ok)throw Error(m.reason)
 const parts=prepareInlineRows(m.model,pick);if(!parts)throw Error('selection proof failed');return {m:m.model,parts}}
function apply(s:string,pick:{start:number;end:number}|InlineRowPick[],cmd:RowAction){const {m,parts}=witness(s,pick)
 const first=planRowFormatting(m,parts,cmd,render,true),full=planRowFormatting(m,parts,cmd,render)
 expect(first?.expectedText).toBe(full?.expectedText);return full?.expectedText}
function codeNodes(s:string){const out:unknown[]=[];function walk(n:{Type:string;Children?:any[]}){if(n.Type==='NodeCodeSpan')out.push(n);else n.Children?.forEach(walk)}walk(JSON.parse(render(s)));return out}
const sample="写出 `$name`、`${name}` 和 `$(printf 'ok')`。确认代码内容准确。"
const visible="写出 $name、${name} 和 $(printf 'ok')。确认代码内容准确。"
describe('whole inline code atom strike',()=>{
 it('places one outer mark around the full multilingual sentence, repeats and clears it without modifying any code AST',()=>{
  const raw={start:0,end:sample.length},pick:InlineRowPick[]=[{index:0,item:-1,start:0,end:visible.length,observed:visible}],want='~~'+sample+'~~'
  expect(apply(sample,raw,'strike')).toBe(want);expect(apply(sample,pick,'strike')).toBe(want)
  expect(codeNodes(want)).toEqual(codeNodes(sample))
  const {parts}=witness(want,pick);expect(rowFormattingPressed(parts,'strike')).toBe(true)
  expect(apply(want,pick,'strike')).toBe(sample);expect(apply(want,pick,'clear')).toBe(sample)
  expect(apply(want,{start:2,end:want.length-2},'strike')).toBe(sample)
 })
 it.each([['bold','__'],['italic','_']] as const)('allows %s across complete code inside an outer strike', (cmd,marker)=>{
  const struck='~~'+sample+'~~',marked=marker+'写出'+marker+' '+marker+"`$name`、`${name}`"+marker+' '+marker+'和'+marker+' '+marker+"`$(printf 'ok')`。确认代码内容准确。"+marker,want='~~'+marked+'~~',pick:InlineRowPick[]=[{index:0,item:-1,start:0,end:visible.length,observed:visible}]
  const result=apply(struck,pick,cmd);expect(result).toBe(want);expect(codeNodes(want)).toEqual(codeNodes(sample))
  const {parts}=witness(want,pick);expect(rowFormattingPressed(parts,cmd)).toBe(true);expect(rowFormattingPressed(parts,'strike')).toBe(true)
  expect(apply(want,pick,cmd)).toBe(struck)
  expect(apply(want,pick,'strike')).toBe(marked)
 })
 it('only fully selected code atoms contribute an outer strike, partial literal remains unmodified',()=>{
  const s='Before `literal` tail',a=s.indexOf('literal'),b=a+7
  expect(apply(s,{start:a,end:b},'strike')).toBe('Before ~~`literal`~~ tail')
  const partial=witness(s,{start:a+1,end:b-1});expect(rowFormattingHasTarget(partial.parts,'strike')).toBe(false)
  expect(planRowFormatting(partial.m,partial.parts,'strike',render)).toBeUndefined()
  expect(apply(s,{start:0,end:a+3},'strike')).toBe('~~Before~~ `literal` tail')
  expect(apply(s,{start:a+3,end:s.length},'strike')).toBe('Before `literal` ~~tail~~')
 })
 it('preserves other enclosing marks and links while clearing strike from a complete atom',()=>{
  const s='**bold ~~`code`~~ text**',a=s.indexOf('code'),b=a+4
  expect(apply(s,{start:a,end:b},'clear')).toBe('**bold `code` text**')
  expect(apply(s,{start:a+1,end:b},'clear')).toBeUndefined()
  const q='~~[`code`](https://example.invalid)~~',qa=q.indexOf('code')
  expect(apply(q,{start:qa,end:qa+4},'clear')).toBe('[`code`](https://example.invalid)')
 })
 it('wraps whole code in bold and italic, keeps partial code protected',()=>{
  const s='Alpha `code` Bravo',span={start:0,end:s.length},a=s.indexOf('code')
  expect(apply(s,span,'bold')).toBe('**Alpha `code` Bravo**')
  expect(apply(s,span,'italic')).toBe('*Alpha `code` Bravo*')
  const {m,parts}=witness(s,{start:a,end:a+4});for(const [action,mark] of [['bold','**'],['italic','*']] as const){expect(rowFormattingHasTarget(parts,action)).toBe(true);expect(planRowFormatting(m,parts,action,render)?.expectedText).toBe('Alpha '+mark+'`code`'+mark+' Bravo');const partial=witness(s,{start:a+1,end:a+3});expect(rowFormattingHasTarget(partial.parts,action)).toBe(false);expect(planRowFormatting(partial.m,partial.parts,action,render)).toBeUndefined()}
  expect(apply('**`code`**',{start:3,end:7},'clear')).toBe('`code`');expect(apply('*`code`*',{start:2,end:6},'clear')).toBe('`code`');expect(rowFormattingNoop(parts,'clear')).toBe(true);expect(planRowFormatting(m,parts,'clear',render)).toBeUndefined()
 })
 it('retains exact distinct atom identities and internal ASCII space',()=>{
  const s='`a b` ``a b`` tail',start=s.indexOf('a b'),end=s.lastIndexOf('a b')+1
  const want='~~`a b`~~ ``a b`` tail'
  expect(apply(s,{start,end},'strike')).toBe(want);expect(codeNodes(want)).toEqual(codeNodes(s))
 })
 it('skips cross-heading and complete fence, strikes only ordinary rows and complete inline code',()=>{
  const s='# Heading\n\nAlpha `x`\n\n~~~txt\ncode\n~~~\n\nBravo'
  expect(apply(s,{start:s.indexOf('Heading'),end:s.length},'strike')).toBe('# Heading\n\n~~Alpha `x`~~\n\n~~~txt\ncode\n~~~\n\n~~Bravo~~')
 })
 it.each([['bold','**'],['italic','*']] as const)('formats complete code atoms across mixed list roots while preserving a partial endpoint: %s',(cmd,marker)=>{
  const source='1. Alpha `one`\n2. Beta\n\n- Gamma `two` tail',start=source.indexOf('Alpha'),end=source.indexOf('two')+2
  const want='1. '+marker+'Alpha `one`'+marker+'\n2. '+marker+'Beta'+marker+'\n\n- '+marker+'Gamma'+marker+' `two` tail'
  expect(apply(source,{start,end},cmd)).toBe(want);expect(codeNodes(want)).toEqual(codeNodes(source))
 })
 it('rejects tampered code subtree even when its displayed label is unchanged',()=>{
  const {m,parts}=witness(sample,{start:0,end:sample.length})
  const forged=(src:string)=>{const doc=JSON.parse(render(src));const walk=(n:any)=>{if(n.Type==='NodeCodeSpan')n.CodeMarkerLen=99;n.Children?.forEach(walk)};walk(doc);return JSON.stringify(doc)}
  expect(planRowFormatting(m,parts,'strike',forged)).toBeUndefined()
 })
})