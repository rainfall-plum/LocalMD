import {describe,expect,it} from 'vitest'
import {applySourceEdits,createSourceSnapshot,proveSourceRange,validateSourceEdits,type SourceEdit,type SourceSnapshot} from '../editor/source-proof'
import type {SourceRange} from '../editor/edit-context'
const clear={confidence:'exact' as const,protection:'clear' as const,witness:'planner-local-test-evidence'}
const prove=(snapshot:SourceSnapshot,range:SourceRange,insert:string,expectedBefore?:string):SourceEdit=>{
  const x=proveSourceRange(snapshot,range,clear,expectedBefore)
  if(!x.ok)throw Error(x.reason)
  return {proof:x.proof,insert}
}
describe('revision-bound source slice proofs',()=>{
  it('uses UTF-16 offsets, preserves BMP/surrogate pairs, BOM, CRLF and untouched author text',()=>{
    const original='\ufeffA😀中\r\nrepeat\r\nrepeat\r\n'
    const snapshot=createSourceSnapshot(original,{docId:'qa',sourceRevision:7,epoch:3})
    const start=original.lastIndexOf('repeat')
    const replacement=prove(snapshot,{start,end:start+6},'替代😀','repeat')
    expect(replacement.proof.before).toBe('repeat')
    expect(replacement.proof.revision).toBe(snapshot)
    expect(applySourceEdits(snapshot,[replacement])).toEqual({ok:true,text:'\ufeffA😀中\r\nrepeat\r\n替代😀\r\n'})
    expect(snapshot.source).toBe(original)
    expect(Object.isFrozen(replacement.proof)).toBe(true)
    expect(Object.isFrozen(replacement.proof.range)).toBe(true)
  })
  it('rejects stale identity even if selected characters recur unchanged in a new snapshot',()=>{
    const old=createSourceSnapshot('A\nrepeat\nrepeat',{docId:'qa',sourceRevision:4,epoch:2})
    const edit=prove(old,{start:2,end:8},'new','repeat')
    expect(applySourceEdits(createSourceSnapshot(old.source,{docId:'qa',sourceRevision:4,epoch:2}),[edit])).toEqual({ok:false,reason:'staleRevision'})
    expect(applySourceEdits(createSourceSnapshot(old.source+'!',{docId:'qa',sourceRevision:5,epoch:2}),[edit])).toEqual({ok:false,reason:'staleRevision'})
    expect(applySourceEdits(createSourceSnapshot(old.source,{docId:'other',sourceRevision:4,epoch:2}),[edit])).toEqual({ok:false,reason:'staleRevision'})
    expect(proveSourceRange(old,{start:2,end:8},clear,'different')).toEqual({ok:false,reason:'beforeMismatch'})
    expect(validateSourceEdits(old,[{...edit,proof:{...edit.proof}}])).toEqual({ok:false,reason:'invalidProof'})
  })
  it('accepts the shared clean AST snapshot but rejects dirty or mutated snapshots',()=>{
    const view={source:'- A\n- B',docId:'qa',sourceRevision:5,dialect:'lute',dirty:false,epoch:2}
    const edit=prove(view,{start:4,end:4},'  ','')
    expect(applySourceEdits(view,[edit])).toEqual({ok:true,text:'- A\n  - B'})
    expect(proveSourceRange({...view,dirty:true},{start:4,end:4},clear)).toEqual({ok:false,reason:'dirtySnapshot'})
    expect(proveSourceRange(createSourceSnapshot(view.source,{dirty:true}),{start:4,end:4},clear)).toEqual({ok:false,reason:'dirtySnapshot'})
    view.sourceRevision++
    expect(validateSourceEdits(view,[edit])).toEqual({ok:false,reason:'staleRevision'})
    view.sourceRevision--
    view.source='- A\n- B!'
    expect(validateSourceEdits(view,[edit])).toEqual({ok:false,reason:'staleRevision'})
  })
  it('does not promote an ambiguous/over-budget/unsupported or protected witness',()=>{
    const snapshot=createSourceSnapshot('abc')
    const range={start:0,end:1}
    for(const confidence of ['ambiguous','overBudget','unsupported'] as const)
      expect(proveSourceRange(snapshot,range,{...clear,confidence})).toEqual({ok:false,reason:'notExact'})
    for(const protection of ['known','unknown'] as const)
      expect(proveSourceRange(snapshot,range,{...clear,protection})).toEqual({ok:false,reason:'protected'})
    expect(proveSourceRange(snapshot,range,{...clear,witness:''})).toEqual({ok:false,reason:'notExact'})
  })
  it('rejects invalid indexes, splitting UTF-16 pairs and malformed inserted surrogate sequences',()=>{
    const snapshot=createSourceSnapshot('A😀中')
    for(const range of [{start:-1,end:0},{start:0,end:5},{start:2,end:1},{start:.5,end:1},{start:0,end:Infinity},{start:NaN,end:0}])
      expect(proveSourceRange(snapshot,range,clear)).toEqual({ok:false,reason:'invalidRange'})
    for(const range of [{start:2,end:2},{start:1,end:2},{start:2,end:3}])
      expect(proveSourceRange(snapshot,range,clear)).toEqual({ok:false,reason:'splitSurrogate'})
    const edit=prove(snapshot,{start:1,end:3},'😃','😀')
    expect(applySourceEdits(snapshot,[edit])).toEqual({ok:true,text:'A😃中'})
    for(const insert of ['\ud800','\udc00','\ud800x','x\udc00'])
      expect(applySourceEdits(snapshot,[{...edit,insert}])).toEqual({ok:false,reason:'invalidInsert'})
  })
  it('validates all edits before constructing output; orders disjoint ranges, rejects interior and duplicate point',()=>{
    const snapshot=createSourceSnapshot('ABCDEF')
    const x=prove(snapshot,{start:1,end:3},'x','BC'), y=prove(snapshot,{start:4,end:5},'y','E')
    expect(applySourceEdits(snapshot,[y,x])).toEqual({ok:true,text:'AxDyF'})
    const inside=prove(snapshot,{start:2,end:2},'!','')
    const intersect=prove(snapshot,{start:2,end:4},'z','CD')
    expect(validateSourceEdits(snapshot,[x,inside])).toEqual({ok:false,reason:'overlap'})
    expect(validateSourceEdits(snapshot,[x,intersect])).toEqual({ok:false,reason:'overlap'})
    expect(validateSourceEdits(snapshot,[inside,inside])).toEqual({ok:false,reason:'overlap'})
    expect(snapshot.source).toBe('ABCDEF')
    expect(applySourceEdits(snapshot,[])).toEqual({ok:true,text:'ABCDEF'})
  })
  it('allows a zero-width insertion at the replacement start for exact Setext conversion',()=>{
    const snapshot=createSourceSnapshot('Name #\n---')
    const prefix=prove(snapshot,{start:0,end:0},'### ','')
    const titleEnd=prove(snapshot,{start:6,end:6},' #','')
    const underline=prove(snapshot,{start:6,end:10},'','\n---')
    expect(applySourceEdits(snapshot,[underline,prefix,titleEnd])).toEqual({ok:true,text:'### Name # #'})
  })
})