import {beforeAll,describe,it,expect,vi} from 'vitest'
import {createRequire} from 'node:module'
import {AstViewCache} from '../editor/ast-view'
import {buildBlockModel,buildCurrentBlockModel,blockWitnesses,readBlockObservation,CurrentBlockModelCache} from '../editor/block-model'
import {planBlockTransaction,promoteVerifiedPlainMove} from '../editor/block-transaction'

const require=createRequire(import.meta.url)
let render
beforeAll(()=>{
 require('../node_modules/vditor/dist/js/lute/lute.min.js')
 const lute=globalThis.Lute.New();lute.SetHeadingID(true);render=s=>lute.RenderJSON(s)
})
const doc='Alpha\n\nBravo\n\nCharlie\n\nDelta'
const snap=(source=doc,overrides={})=>Object.freeze({source,sourceRevision:5,docId:'fixture-iframe',dialect:'mode-epoch-owner',dirty:false,...overrides})
function prepared(source=doc,synthetic=false,command={type:'move',before:2}){
 const cache=new AstViewCache(),f=vi.fn(render),base=snap(source)
 const model=synthetic?buildBlockModel(source,base.sourceRevision,f):buildCurrentBlockModel(base,cache,f,false)
 expect(model.ok,model.reason).toBe(true)
 const plan=planBlockTransaction(model.model,{first:0,last:0},command,f)
 expect(plan.ok,plan.reason).toBe(true);expect(plan.kind).toBe('edit')
 const current=snap(plan.expectedText,{sourceRevision:base.sourceRevision+1})
 expect(f.mock.calls.filter(([s])=>s===current.source)).toHaveLength(1)
 cache.invalidate()
 return {cache,f,base,current,plan}
}
describe('candidate AST promotion from an actually current plain root move',()=>{
 it('uses the exact real candidate JSON on next explicit base resolve, rebuilding revision-local ids and preserving boundary checks',()=>{
  const {cache,f,base,current,plan}=prepared()
  const before=f.mock.calls.length
  expect(promoteVerifiedPlainMove(cache,plan,f,base,current)).toBe(true)
  expect(cache.peek(current)).toBeUndefined()
  expect(f.mock.calls.length).toBe(before)
  const next=buildCurrentBlockModel(current,cache,f,false)
  expect(next.ok).toBe(true)
  expect(f.mock.calls.slice(before).filter(([s])=>s===current.source)).toHaveLength(0)
  expect(f.mock.calls.slice(before).filter(([s])=>s.includes('LOCALMDBLOCKBOUNDARY'))).toHaveLength(1)
  const actual=cache.peek(current)
  expect(actual.renderedJson).toBe(render(current.source))
  expect(actual.root.raw).toEqual(JSON.parse(render(current.source)))
  expect(actual.root.id).toBe(current.sourceRevision+':root')
  expect(actual.root.children.every(n=>n.id.startsWith(current.sourceRevision+':'))).toBe(true)
  const independent=buildBlockModel(current.source,current.sourceRevision,render,false)
  expect(next).toEqual(independent)
  expect(blockWitnesses(next.model)).toEqual(blockWitnesses(independent.model))
  cache.invalidate()
  expect(promoteVerifiedPlainMove(cache,plan,f,base,current)).toBe(false)
 })
 it.each(['renderer','base-source','base-revision','base-document','base-dialect','current-source','current-revision','current-document','current-dialect','dirty','mutated-plan'])('does not seed on %s mismatch',(key)=>{
  const {cache,f,base,current,plan}=prepared()
  let from=base,to=current,owner=f
  switch(key){
   case 'renderer':owner=vi.fn(render);break
   case 'base-source':from={...base,source:'WRONG'};break
   case 'base-revision':from={...base,sourceRevision:4};break
   case 'base-document':from={...base,docId:'other'};to={...current,docId:'other'};break
   case 'base-dialect':from={...base,dialect:'other'};to={...current,dialect:'other'};break
   case 'current-source':to={...current,source:'WRONG'};break
   case 'current-revision':to={...current,sourceRevision:7};break
   case 'current-document':to={...current,docId:'other'};break
   case 'current-dialect':to={...current,dialect:'other'};break
   case 'dirty':to={...current,dirty:true};break
   case 'mutated-plan':plan.expectedText='WRONG';break
  }
  expect(promoteVerifiedPlainMove(cache,plan,owner,from,to)).toBe(false)
  expect(cache.peek(current)).toBeUndefined()
  const before=f.mock.calls.length
  expect(cache.resolve(current,f).kind).toBe('ready')
  expect(f.mock.calls.length).toBe(before+1)
 })
 it.each([
  ['synthetic',doc,true,{type:'move',before:2}],
  ['mixed-heading','# Title\n\nAlpha\n\nBravo',false,{type:'move',before:2}],
  ['duplicate',doc,false,{type:'duplicate'}],
  ['delete',doc,false,{type:'delete'}]
 ])('does not issue a receipt for %s',(_label,source,synthetic,command)=>{
  const {cache,f,base,current,plan}=prepared(source,synthetic,command)
  expect(promoteVerifiedPlainMove(cache,plan,f,base,current)).toBe(false)
 })
 it('rejects a copied plan without consuming the real receipt; rejects overwriting a live cache and unvalidated AST objects',()=>{
  const {cache,f,base,current,plan}=prepared()
  expect(promoteVerifiedPlainMove(cache,{...plan},f,base,current)).toBe(false)
  const observation=readBlockObservation(current.source,base.sourceRevision,f,base)
  expect(cache.promoteVerified(current,{...observation})).toBe(false)
  expect(cache.promoteVerified({...current,dialect:'wrong'},observation)).toBe(false)
  expect(cache.resolve(current,f).kind).toBe('ready')
  expect(promoteVerifiedPlainMove(cache,plan,f,base,current)).toBe(false)
 })
 it.each(['invalidate','dirty','different-dialect','different-owner','newer','conflict','stale'])('preserves cache invalidation/contract rules after promotion: %s',kind=>{
  const {cache,f,base,current,plan}=prepared()
  expect(promoteVerifiedPlainMove(cache,plan,f,base,current)).toBe(true)
  const before=f.mock.calls.length
  if(kind==='invalidate'){cache.invalidate();expect(cache.resolve(current,f).kind).toBe('ready')}
  if(kind==='dirty'){expect(cache.resolve({...current,dirty:true},f)).toEqual({kind:'unavailable',reason:'dirty'});expect(cache.resolve(current,f).kind).toBe('ready')}
  if(kind==='different-dialect')expect(cache.resolve({...current,dialect:'new-mode'},f).kind).toBe('ready')
  if(kind==='different-owner')expect(cache.resolve({...current,docId:'new-doc'},f).kind).toBe('ready')
  if(kind==='newer')expect(cache.resolve({...current,sourceRevision:7,source:'NEW'},f).kind).toBe('ready')
  if(kind==='conflict'){
   expect(cache.resolve({...current,source:'conflict'},f)).toEqual({kind:'unavailable',reason:'revisionConflict'})
   expect(cache.resolve(current,f)).toEqual({kind:'unavailable',reason:'revisionConflict'})
  }
  if(kind==='stale'){
   expect(cache.resolve(base,f)).toEqual({kind:'unavailable',reason:'stale'})
   expect(cache.resolve(current,f).kind).toBe('ready')
  }
  expect(f.mock.calls.length-before).toBe(['conflict','stale'].includes(kind)?0:1)
 })
})

describe('shared strict model provenance after P0-2',()=>{
 it('strict model hit can issue a receipt only using its newest exact owner renderer',()=>{
  const cache=new AstViewCache(),models=new CurrentBlockModelCache(),f=vi.fn(render),g=vi.fn(render),base=snap()
  const prior=models.resolve(base,cache,f,false),sample=models.resolve(base,cache,g,false)
  expect(sample.ok&&prior.ok).toBe(true);expect(sample.model).toBe(prior.model)
  const wrong=planBlockTransaction(sample.model,{first:0,last:0},{type:'move',before:2},f)
  const right=planBlockTransaction(sample.model,{first:0,last:0},{type:'move',before:2},g)
  expect(wrong.ok&&right.ok).toBe(true)
  const current=snap(right.expectedText,{sourceRevision:6})
  cache.invalidate()
  expect(promoteVerifiedPlainMove(cache,wrong,f,base,current)).toBe(false)
  expect(promoteVerifiedPlainMove(cache,right,g,base,current)).toBe(true)
 })
 it('literal-only current model cannot issue reusable evidence, even when the final candidate is valid',()=>{
  const cache=new AstViewCache(),f=vi.fn(render),base=snap()
  const literal=buildCurrentBlockModel(base,cache,f,true)
  expect(literal.ok).toBe(true)
  const plan=planBlockTransaction(literal.model,{first:0,last:0},{type:'move',before:2},f)
  expect(plan.ok).toBe(true)
  cache.invalidate()
  expect(promoteVerifiedPlainMove(cache,plan,f,base,snap(plan.expectedText,{sourceRevision:6}))).toBe(false)
 })
 it('a syntactically rejected candidate never hands out a receipt or alters source',()=>{
  const cache=new AstViewCache(),base=snap(),f=vi.fn(s=>s==='Bravo\n\nAlpha\n\nCharlie\n\nDelta'?'{bad':render(s))
  const model=buildCurrentBlockModel(base,cache,f,false)
  expect(model.ok).toBe(true)
  expect(planBlockTransaction(model.model,{first:0,last:0},{type:'move',before:2},f)).toEqual({ok:false,reason:'wouldChangeStructure'})
  expect(cache.peek(base).renderedJson).toBe(render(base.source))
 })
})
