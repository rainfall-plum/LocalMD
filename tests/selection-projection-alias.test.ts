import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {proveSelectionProjectionAlias,selectionAliasObserved,selectionAliasViewMarkdown} from '../editor/selection-projection-alias'
const req=createRequire(import.meta.url);req('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string;Md2VditorDOM:(s:string)=>string;Md2VditorIRDOM:(s:string)=>string;VditorDOM2Md:(s:string)=>string;VditorIRDOM2Md:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
const prove=(a:string,b:string)=>proveSelectionProjectionAlias(a,b,5,render)
describe('selection-only reversible raw Markdown projection aliases',()=>{
 it('proves NBSP text leaves and redundant root gap, with unchanged inline syntax',()=>{
  const raw='## Heading\n\nA\u00a0**bold** text\n\n\n\nSame text\n\nSame text\n\n`opaque` code\n'
  const view=raw.replace('\u00a0',' ').replace('\n\n\n\n','\n\n')
  const witness=prove(raw,view)
  expect(witness).toBeDefined()
  expect(witness?.matchesRoot(1,'A\u00a0**bold** text','A **bold** text')).toBe(true)
  expect(witness?.matchesRoot(1,'Same text','Same text')).toBe(false)
  expect(witness?.matchesRoot(2,'Same text','Same text')).toBe(true)
  expect(witness?.matchesRoot(3,'Same text','Same text')).toBe(true)
  expect(witness?.revision).toBe(5)
 })
 it('independently proves before and after partial formatting raw endpoints, without replacing NBSP',()=>{
  const raw='A\u00a0word\n\n\nTail text'
  const after='A\u00a0**word**\n\n\nTail text'
  const projection=(s:string)=>s.replace('\u00a0',' ').replace('\n\n\n','\n\n')
  expect(prove(raw,projection(raw))).toBeDefined()
  expect(prove(after,projection(after))).toBeDefined()
  expect(after).toContain('\u00a0')
  expect(after).toContain('\n\n\n')
 })
 it('mirrors the rich getMarkdown view rather than the NBSP-preserving direct Lute candidate',()=>{
  const raw='Before\n\nAlpha\u00a0and Bravo\n\n\nAfter'
  const after=raw.replace('Alpha','A**lph**a')
  for(const project of [
   (s:string)=>lute.VditorDOM2Md(lute.Md2VditorDOM(s)),
   (s:string)=>lute.VditorIRDOM2Md(lute.Md2VditorIRDOM(s))
  ]){
   for(const input of [raw,after]){
    const candidate=project(input).replace(/\n+$/,'')
    expect(candidate).toContain('\u00a0') // direct Lute is NOT the getter.
    const view=selectionAliasViewMarkdown(candidate)
    expect(view).not.toContain('\u00a0');expect(view).not.toBe(candidate)
    expect(prove(input,view)).toBeDefined()
    expect(input).toContain('\u00a0');expect(input).toContain('\n\n\n')
   }
  }
 })
 it('preserves complete tilde fence bytes while proving the WYS backtick view',()=>{
  const fence='~~~txt\nCODEONLY\n~~~',projected='\x60\x60\x60txt\nCODEONLY\n\x60\x60\x60'
  const raw='Alpha\n\n'+fence+'\n\nBravo\u00a0tail'
  const after=raw.replace('Alpha','A**lpha**').replace('Bravo','**Brav**o')
  for(const source of [raw,after]){
   const view=selectionAliasViewMarkdown(lute.VditorDOM2Md(lute.Md2VditorDOM(source))).replace(/\n+$/,'')
   const witness=prove(source,view)
   expect(witness).toBeDefined()
   expect(witness?.matchesRoot(1,fence,projected)).toBe(true)
   expect(witness?.matchesRoot(0,fence,projected)).toBe(false)
   expect(source).toContain(fence)
  }
 })
 it('rejects ambiguous, mismatched, indented or changed fence projections',()=>{
  const old='~~~txt\nCODEONLY\n~~~',next='\x60\x60\x60txt\nCODEONLY\n\x60\x60\x60'
  for(const [a,b] of [
   [old,next.replace('CODEONLY','CODEchanged')],[old,next.replace('txt','js')],
   [old,next.replace('txt',' txt')],['~~~txt\nCODEONLY\n~~~~',next],
   ['~~~~txt\nCODEONLY\n~~~~',next],['~~~txt\nCODEONLY','\x60\x60\x60txt\nCODEONLY\n\x60\x60\x60'],
   ['  '+old,'  '+next],['~~~txt\n\x60\x60\x60\n~~~','\x60\x60\x60txt\n\x60\x60\x60\n\x60\x60\x60'],
   ['~~~txt\nCODE\u00a0ONLY\n~~~','\x60\x60\x60txt\nCODE ONLY\n\x60\x60\x60'],
   [next,old]
  ])expect(prove(a,b)).toBeUndefined()
 })
 it('rejects NBSP changes in opaque code, link labels/destinations and structural source',()=>{
  for(const raw of ['`a\u00a0b`','[a\u00a0b](https://x.example)','[a](https://x.example/a\u00a0b)','- a\u00a0b','```txt\na\u00a0b\n```']){
    expect(prove(raw,raw.replace('\u00a0',' '))).toBeUndefined()
  }
 })
 it('rejects leading and terminal LF, hard break, native syntax and unrelated losses',()=>{
  for(const [raw,view] of [
   ['\n\n\nA','\n\nA'],['A\n\n\n','A\n\n'],['A\n\nB','A\nB'],['A  \nB','A\nB'],
   ['A\u00a0B','A  B'],['A\u00a0B','A\u00a0b'],['A\u00a0B\n\n- [x] done','A B\n\n- [X] done'],
   ['- A\n\n\n  continuation','- A\n\n  continuation'],['A\r\n\r\n\r\nB','A\n\nB'],
   ['\u00a0A',' A']
  ])expect(prove(raw,view)).toBeUndefined()
 })
 it('rejects same source, mismatched alias and over-budget before parser use',()=>{
  let calls=0;const counted=(s:string)=>{calls++;return render(s)}
  expect(proveSelectionProjectionAlias('A','A',1,counted)).toBeUndefined()
  expect(proveSelectionProjectionAlias('a\u00a0b','A b',1,counted)).toBeUndefined()
  const big='a\u00a0b '.repeat(16385)
  expect(proveSelectionProjectionAlias(big,big.replace(/\u00a0/g,' '),1,counted)).toBeUndefined()
  expect(calls).toBe(0)
 })
 it('only permits exact visible offset preservation for known whitespace projection',()=>{
  expect(selectionAliasObserved('A\u00a0B','A B')).toBe(true)
  expect(selectionAliasObserved('A B','A\u00a0B')).toBe(false)
  expect(selectionAliasObserved('A\u00a0B','A  B')).toBe(false)
  expect(selectionAliasObserved('A\nB','A B')).toBe(false)
  expect(selectionAliasObserved('选中文字','选中文字')).toBe(true)
 })
})
