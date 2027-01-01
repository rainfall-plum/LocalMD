import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {proveReferenceGap,restoreReferenceGap} from '../editor/reference-gap'
const req=createRequire(import.meta.url);req('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
const def='[topic]: https://example.org/'
const raw='Start\n\nA [linked][topic] paragraph.\n\n'+def+'\n\nSelect Needle here now.\n\n## Heading\n\nEnd'
const project=(s:string)=>s.replace(def+'\n\n',def+'\n')
describe('only singleton reference-definition separator fidelity',()=>{
 it('restores the exact original full AST during sequential marks, undo/redo and ordinary typing',()=>{
  const proof=proveReferenceGap(raw,project(raw),1,render)!
  expect(proof).toBeDefined();expect(render(raw)).not.toBe(render(project(raw)))
  const want=[raw,raw.replace('Needle','**Needle**'),raw.replace('Needle','***Needle***'),
   raw.replace('Needle','***~~Needle~~***')]
  let prior=raw
  for(const expected of [...want,...want.slice().reverse(),...want, want[3].replace('End','EndZ')]){
   const restored=restoreReferenceGap(proof,prior,project(expected))
   expect(restored).toBe(expected);expect(render(restored!)).toBe(render(expected));prior=restored!
  }
 })
 it('does not certify or restore duplicate reference anchors',()=>{
  const both=raw+'\n\n'+def+'\n\nAnother paragraph'
  expect(proveReferenceGap(both,project(both),1,render)).toBeUndefined()
  const proof=proveReferenceGap(raw,project(raw),1,render)!
  expect(restoreReferenceGap(proof,raw,project(both))).toBeUndefined()
 })
 it('does not invent separators when the actual definition is edited',()=>{
  const proof=proveReferenceGap(raw,project(raw),1,render)!
  expect(restoreReferenceGap(proof,raw,project(raw).replace('https://example.org/','https://different.invalid/'))).toBeUndefined()
  expect(restoreReferenceGap(proof,raw.replace(def,def+'x'),project(raw))).toBeUndefined()
 })
 it('rejects unrelated or multiple source changes even alongside the known gap',()=>{
  for(const [r,p] of [[raw+'\n\n- [x] done',project(raw)+'\n\n- [X] done'],
   [raw+'\n\n[second]: https://example.net/\n\nLast',project(raw)+'\n\n[second]: https://example.net/\nLast'],
   [raw.replace(def+'\n\n',def+'\n\n\n'),project(raw)],
   [raw,raw.replace('Needle','needle')],['- [x] done','- [X] done']])
   expect(proveReferenceGap(r,p,1,render)).toBeUndefined()
 })
 it('does not run new mount-time AST parsing beyond the narrow source budget',()=>{
  const large=raw+'\n\n'+'long text '.repeat(3277)
  let calls=0
  expect(proveReferenceGap(large,project(large),1,s=>{calls++;return render(s)})).toBeUndefined()
  expect(calls).toBe(0)
 })
 it('prevents reuse of a manufactured reference witness',()=>{
  expect(restoreReferenceGap({line:def},raw,project(raw))).toBeUndefined()
 })
})
