import {describe,it,expect} from 'vitest'
import {EditHistory,EDIT_HISTORY_LIMITS} from '../editor/edit-history'
import {createSourceSnapshot,proveSourceRange} from '../editor/source-proof'

const stamp=s=>({domain:s.domain,segment:s.segment,stateId:s.stateId,sourceRevision:s.sourceRevision})
const sel=(mode='wysiwyg',anchor=0,focus=anchor)=>({kind:'source',mode,anchor,focus})
const unknown=mode=>({kind:'unknown',mode})
const receipt=(s,{mode='wysiwyg',batchId,kind=batchId===undefined?'command':'native',token={},before=sel(mode),after=sel(mode),...rest}={})=>
  ({...stamp(s),kind,mode,batchId,token,beforeSelection:before,afterSelection:after,...rest})
const native=(s,direction,batchId,mode='wysiwyg',token={})=>({...stamp(s),direction,batchId,mode,token})
const plan=r=>{expect(r.ok,r.reason).toBe(true);return r.plan}
const accepted=r=>{expect(r.ok,r.reason).toBe(true);return r.state}
const rejected=(r,reason)=>expect(r).toEqual({ok:false,reason})
function record(h,after,opts={},rev=h.state().sourceRevision+1,proof){
  const p=plan(h.prepareRecord(h.state(),after,receipt(h.state(),opts),proof))
  return accepted(h.commit(p,after,rev))
}
function move(h,dir,proof){
  const p=plan(dir==='undo'?h.prepareUndo(h.state(),proof):h.prepareRedo(h.state(),proof))
  return {plan:p,state:accepted(h.commit(p,p.source,h.state().sourceRevision+1))}
}
const newHistory=(text='A',rev=0,limits)=>{const h=new EditHistory(limits);h.seed(text,rev,'opaque-host-domain');return h}
function verified(h,ranges,overrides={}){
  const s=h.state(),snapshot=createSourceSnapshot(s.source,{sourceRevision:s.sourceRevision,...overrides})
  const edits=ranges.map(([start,end,insert])=>{
    const r=proveSourceRange(snapshot,{start,end},{confidence:'exact',protection:'clear',witness:'test exact'},s.source.slice(start,end))
    expect(r.ok).toBe(true)
    return {proof:r.proof,insert}
  })
  return {snapshot,edits}
}

describe('S5 document history identity, preparation and receipts',()=>{
  it('seed and equal-source/noop receipts never enter or truncate the ledger',()=>{
    const h=new EditHistory(),s=h.seed('initial',3,'domain')
    expect(Object.isFrozen(s)).toBe(true)
    expect(s).toMatchObject({domain:'domain',source:'initial',sourceRevision:3,cursor:0,entryCount:0,deltaBytes:0,canUndo:false,canRedo:false})
    const p=plan(h.prepareRecord(s,'initial',receipt(s,{before:unknown('wysiwyg'),after:unknown('wysiwyg')})))
    expect(p.kind).toBe('noOp');expect(h.state()).toBe(s)
    const n=accepted(h.commit(p,'initial',3))
    expect(n.stateId).toBe(s.stateId);expect(n.entryCount).toBe(0)
    record(h,'edited');move(h,'undo')
    const before=h.state()
    record(h,before.source,{before:unknown('wysiwyg'),after:unknown('wysiwyg')},before.sourceRevision)
    expect(h.state().canRedo).toBe(true);expect(h.state().entryCount).toBe(1)
  })
  it('preparation is read-only, abort consumes the plan and receipt, and no forged plan can commit',()=>{
    const h=newHistory(),s=h.state(),r=receipt(s),p=plan(h.prepareRecord(s,'AB',r))
    expect(h.state()).toBe(s)
    expect(Object.isFrozen(p)).toBe(true);expect(Object.isFrozen(p.selection)).toBe(true)
    rejected(h.commit({...p},'AB',1),'invalidPlan')
    expect(h.state()).toBe(s)
    expect(h.abort(p)).toBe(true)
    expect(h.abort(p)).toBe(false)
    rejected(h.commit(p,'AB',1),'invalidPlan')
    rejected(h.prepareRecord(s,'AB',r),'duplicateReceipt')
    expect(h.state()).toBe(s)
  })
  it('only one pending plan is retained; another preparation supersedes it without a write',()=>{
    const h=newHistory(),s=h.state(),r=receipt(s)
    const first=plan(h.prepareRecord(s,'AB',r))
    rejected(h.prepareRecord(s,'AB',r),'duplicateReceipt')
    const second=plan(h.prepareRecord(s,'AC',receipt(s)))
    expect(h.state()).toBe(s)
    rejected(h.commit(first,'AB',1),'invalidPlan')
    rejected(h.prepareRecord(s,'AB',r),'duplicateReceipt')
    accepted(h.commit(second,'AC',1))
    rejected(h.commit(second,'AC',1),'invalidPlan')
    expect(h.state().source).toBe('AC')
    expect(h.state().entryCount).toBe(1)
  })
  it('an exact observed source and new source revision are mandatory; failed commit cannot be replayed',()=>{
    const h=newHistory(),s=h.state()
    let p=plan(h.prepareRecord(s,'AB',receipt(s)))
    rejected(h.commit(p,'wrong',1),'observedMismatch')
    rejected(h.commit(p,'AB',1),'invalidPlan')
    expect(h.state()).toBe(s)
    p=plan(h.prepareRecord(s,'AB',receipt(s)))
    rejected(h.commit(p,'AB',0),'invalidRevision')
    expect(h.state()).toBe(s)
    p=plan(h.prepareRecord(s,'AB',receipt(s)))
    rejected(h.commit(p,'AB',NaN),'invalidRevision')
    expect(h.state()).toBe(s)
    const next=record(h,'AB',{},9)
    expect(next.sourceRevision).toBe(9) // native batch may cover several source revisions
  })
  it('rejects stale state copies, other-domain receipts, and old permits after seed even for identical source',()=>{
    const h=newHistory(),s=h.state(),r=receipt(s)
    rejected(h.prepareRecord({...s},'AB',r),'staleState')
    rejected(h.prepareRecord(s,'AB',{...r,domain:'unrelated'}),'invalidReceipt')
    rejected(h.prepareRecord(s,'AB',{...r,segment:7}),'invalidReceipt')
    rejected(h.prepareRecord(s,'AB',{...r,sourceRevision:8}),'invalidReceipt')
    const p=plan(h.prepareRecord(s,'AB',r))
    const newDomain=h.seed('A',0,'a different grant')
    expect(newDomain.stateId).not.toBe(s.stateId)
    rejected(h.commit(p,'AB',1),'invalidPlan')
    rejected(h.prepareRecord(newDomain,'AB',r),'invalidReceipt')
    const sameDomain=h.seed('A',0,'a different grant')
    expect(sameDomain.stateId).not.toBe(newDomain.stateId)
    rejected(h.prepareRecord(newDomain,'AB',receipt(newDomain)),'staleState')
  })
  it.each([null,0,'bad',undefined])('invalid receipt token does not prepare %o',token=>{
    const h=newHistory(),s=h.state(),r={...receipt(s),token}
    rejected(h.prepareRecord(s,'AB',r),'invalidReceipt')
    expect(h.state()).toBe(s)
  })
  it('native record requires a real batch ID and rejects an already recorded ID even with a different token',()=>{
    const h=newHistory(),s=h.state()
    rejected(h.prepareRecord(s,'AB',receipt(s,{kind:'native'})),'invalidReceipt')
    record(h,'AB',{batchId:'native-instance:0:1'})
    const n=h.state()
    rejected(h.prepareRecord(n,'ABC',receipt(n,{batchId:'native-instance:0:1'})),'duplicateReceipt')
    expect(h.state()).toBe(n)
  })
})

describe('batch identity, native replay and cross-mode cursor',()=>{
  it('fast one receipt gives one Undo; slow two actual receipts give two Undos, not a time heuristic',()=>{
    const a=newHistory('ALPHA'),b=newHistory('ALPHA')
    record(a,'ALPHA\nNEWLINE',{batchId:1},7)
    expect(move(a,'undo').state.source).toBe('ALPHA')
    expect(move(a,'redo').state.source).toBe('ALPHA\nNEWLINE')
    record(b,'ALPHA\nNEWLIN',{batchId:1},6)
    record(b,'ALPHA\nNEWLINE',{batchId:2},7)
    expect(move(b,'undo').state.source).toBe('ALPHA\nNEWLIN')
    expect(move(b,'undo').state.source).toBe('ALPHA')
    expect(move(b,'redo').state.source).toBe('ALPHA\nNEWLIN')
    expect(move(b,'redo').state.source).toBe('ALPHA\nNEWLINE')
  })
  it('native replay of exactly the recorded batch moves cursor without a duplicate entry or bytes',()=>{
    const h=newHistory('alpha'),seed=h.state()
    const after=record(h,'alpha!',{batchId:'native:step:1',before:sel('wysiwyg',4,1),after:sel('wysiwyg',6)})
    const bytes=after.deltaBytes
    const r=native(after,'undo','native:step:1')
    rejected(h.prepareUndo(after,{...r,batchId:'another-step'}),'nativeMismatch')
    rejected(h.prepareUndo(after,{...r,mode:'ir'}),'nativeMismatch')
    rejected(h.prepareUndo(after,{...r,direction:'redo'}),'nativeMismatch')
    const undo=move(h,'undo',r)
    expect(undo.plan.selection).toEqual(sel('wysiwyg',4,1))
    expect(undo.state.source).toBe(seed.source);expect(undo.state.stateId).toBe(seed.stateId)
    expect(undo.state.sourceRevision).toBeGreaterThan(after.sourceRevision)
    expect(undo.state.deltaBytes).toBe(bytes);expect(undo.state.entryCount).toBe(1)
    const replay=native(h.state(),'redo','native:step:1')
    const redo=move(h,'redo',replay)
    expect(redo.plan.selection).toEqual(sel('wysiwyg',6))
    expect(redo.state.source).toBe(after.source);expect(redo.state.stateId).toBe(after.stateId)
    expect(redo.state.deltaBytes).toBe(bytes);expect(redo.state.entryCount).toBe(1)
    rejected(h.prepareUndo(h.state(),{...native(h.state(),'undo','native:step:1'),token:replay.token}),'duplicateReceipt')
  })
  it('mode remount begins a native segment while preserving continuous document history and selection witnesses',()=>{
    const h=newHistory('one'),s0=h.state()
    const s1=record(h,'one!',{mode:'wysiwyg',batchId:7,before:sel('wysiwyg',1),after:sel('wysiwyg',4)})
    const m1=accepted(h.beginSegment(s1))
    expect(m1.segment).toBe(s1.segment+1);expect(m1.source).toBe(s1.source);expect(m1.stateId).toBe(s1.stateId)
    expect(m1.entryCount).toBe(1);expect(m1.cursor).toBe(1);expect(m1.sourceRevision).toBe(s1.sourceRevision)
    rejected(h.prepareUndo(m1,native(m1,'undo',7,'wysiwyg')),'nativeMismatch')
    const s2=record(h,'one!?',{mode:'ir',batchId:7,before:sel('ir',4),after:sel('ir',5)})
    const m2=accepted(h.beginSegment(s2))
    rejected(h.prepareUndo(m2,native(m2,'undo',7,'ir')),'nativeMismatch')
    let o=move(h,'undo');expect(o.state.source).toBe('one!');expect(o.state.stateId).toBe(s1.stateId);expect(o.plan.native.segment).toBe(m1.segment)
    expect(o.plan.selection).toEqual(sel('ir',4))
    o=move(h,'undo');expect(o.state.source).toBe('one');expect(o.state.stateId).toBe(s0.stateId);expect(o.plan.selection).toEqual(sel('wysiwyg',1))
    expect(move(h,'redo').state.source).toBe('one!')
    expect(move(h,'redo').state.source).toBe('one!?')
  })
  it('a pending native or source plan cannot survive an epoch change; explicit command with native batch is replayable once',()=>{
    const h=newHistory('text'),s=h.state(),p=plan(h.prepareRecord(s,'text!',receipt(s,{kind:'command',batchId:'command:actual:1'})))
    const segment=accepted(h.beginSegment(s))
    rejected(h.commit(p,'text!',1),'invalidPlan')
    expect(segment.source).toBe('text');expect(segment.entryCount).toBe(0)
    record(h,'text!',{kind:'command',batchId:'command:actual:1'})
    expect(move(h,'undo',native(h.state(),'undo','command:actual:1')).state.source).toBe('text')
    expect(move(h,'redo',native(h.state(),'redo','command:actual:1')).state.source).toBe('text!')
  })
  it('new edit from old cursor truncates redo; equal text in distinct history states is not mistaken for one entry',()=>{
    const h=newHistory('A'),initial=h.state()
    const b=record(h,'B'),aAgain=record(h,'A')
    expect(aAgain.stateId).not.toBe(initial.stateId)
    expect(move(h,'undo').state.stateId).toBe(b.stateId)
    const branch=record(h,'C')
    expect(branch.canRedo).toBe(false)
    rejected(h.prepareRedo(branch),'noRedo')
    expect(move(h,'undo').state.source).toBe('B')
    expect(move(h,'redo').state.source).toBe('C')
    expect(move(h,'undo').state.source).toBe('B')
    expect(move(h,'undo').state.source).toBe('A')
    expect(h.state().stateId).toBe(initial.stateId)
  })
  it('unknown and invalid selection never manufacture reversible state; an explicit barrier cannot be crossed',()=>{
    const h=newHistory('a')
    record(h,'ab')
    let s=h.state()
    rejected(h.prepareRecord(s,'abc',receipt(s,{after:unknown('wysiwyg')})),'unknownSelection')
    rejected(h.prepareRecord(s,'abc',receipt(s,{after:sel('wysiwyg',99)})),'invalidSelection')
    rejected(h.prepareRecord(s,'abc',receipt(s,{after:sel('ir')})),'invalidSelection')
    expect(h.state()).toBe(s)
    const barrier=accepted(h.barrier(s,'abc',s.sourceRevision+2,'unknownSelection'))
    expect(barrier).toMatchObject({source:'abc',canUndo:false,canRedo:false,entryCount:0,deltaBytes:0,barrierReason:'unknownSelection'})
    expect(barrier.segment).toBe(s.segment+1)
    rejected(h.prepareUndo(barrier),'noUndo')
    record(h,'abcd',{mode:'sv'})
    expect(move(h,'undo').state.source).toBe('abc')
    rejected(h.prepareUndo(h.state()),'noUndo')
  })
})

describe('UTF-16 range proof and bounded delta storage',()=>{
  it('does not split surrogate pairs even when common prefix shares one half; preserves exact selection direction',()=>{
    const h=newHistory('A😀B'),s=h.state()
    rejected(h.prepareRecord(s,'A😃B',receipt(s,{before:sel('wysiwyg',2)})),'invalidSelection')
    const changed=record(h,'A😃B',{before:sel('wysiwyg',3,1),after:sel('wysiwyg',1,3)})
    expect(changed.deltaBytes).toBe(8)
    const u=move(h,'undo')
    expect(u.state.source).toBe('A😀B');expect(u.plan.selection).toEqual(sel('wysiwyg',3,1))
    const r=move(h,'redo')
    expect(r.state.source).toBe('A😃B');expect(r.plan.selection).toEqual(sel('wysiwyg',1,3))
  })
  it('refuses malformed new/inverse UTF-16 text',()=>{
    const h=newHistory('A'),s=h.state()
    rejected(h.prepareRecord(s,'A\ud800',receipt(s)),'sourceProof')
    const malformed=h.seed('A\ud800',0,'malformed')
    rejected(h.prepareRecord(malformed,'A',receipt(malformed)),'sourceProof')
  })
  it('verified disjoint source edits preserve huge untouched text within a tiny byte budget',()=>{
    const middle='middle text '.repeat(5000),base='A'+middle+'B',next='X'+middle+'Y'
    const h=newHistory(base,7,{maxDeltaBytes:16})
    const s=h.state()
    rejected(h.prepareRecord(s,next,receipt(s)),'deltaBudget')
    const proof=verified(h,[[0,1,'X'],[base.length-1,base.length,'Y']])
    record(h,next,{},8,proof)
    expect(h.state().deltaBytes).toBe(8)
    expect(move(h,'undo').state.source).toBe(base)
    expect(move(h,'redo').state.source).toBe(next)
  })
  it('joins adjacent proven deletes for deterministic inverse ordering, including insert+replacement at one start',()=>{
    const a=newHistory('ABCD',5)
    const proofs=verified(a,[[0,1,''],[1,2,''],[2,3,'']])
    record(a,'D',{},6,proofs)
    expect(a.state().deltaBytes).toBe(6)
    expect(move(a,'undo').state.source).toBe('ABCD')
    expect(move(a,'redo').state.source).toBe('D')
    const b=newHistory('ABC',1)
    record(b,'XYBC',{},2,verified(b,[[0,0,'X'],[0,1,'Y']]))
    expect(move(b,'undo').state.source).toBe('ABC')
    expect(move(b,'redo').state.source).toBe('XYBC')
  })
  it('rejects an old equal-text revision, a forged proof or a candidate not described by the verified edits',()=>{
    const h=newHistory('AB',4),s=h.state()
    const old=verified(h,[[0,1,'X']],{sourceRevision:3})
    rejected(h.prepareRecord(s,'XB',receipt(s),old),'sourceProof')
    const correct=verified(h,[[0,1,'X']])
    rejected(h.prepareRecord(s,'YB',receipt(s),correct),'sourceProof')
    const e=correct.edits[0]
    rejected(h.prepareRecord(s,'XB',receipt(s),{snapshot:correct.snapshot,edits:[{...e,proof:{...e.proof}}]}),'sourceProof')
    expect(h.state()).toBe(s)
  })
  it('evicts only oldest entries under byte budget; oversized transition remains explicit rejection and barrier',()=>{
    const h=newHistory('a',0,{maxDeltaBytes:8})
    record(h,'a123');expect(h.state().deltaBytes).toBe(6)
    record(h,'a12345');expect(h.state().deltaBytes).toBe(4);expect(h.state().entryCount).toBe(1)
    expect(move(h,'undo').state.source).toBe('a123')
    rejected(h.prepareUndo(h.state()),'noUndo')
    const s=h.state(),large='a'.repeat(1000)
    rejected(h.prepareRecord(s,large,receipt(s)),'deltaBudget')
    expect(h.state()).toBe(s)
    const b=accepted(h.barrier(s,large,s.sourceRevision+1,'deltaBudget'))
    expect(b.deltaBytes).toBe(0);expect(b.canRedo).toBe(false)
    rejected(h.prepareUndo(b),'noUndo')
  })
  it('entry cap is 50 even when configured larger, retained undo/redo remains exact',()=>{
    const h=newHistory('',0,{maxEntries:100})
    for(let i=0;i<60;i++)record(h,h.state().source+'x')
    expect(h.state().entryCount).toBe(50);expect(h.state().cursor).toBe(50)
    expect(h.state().deltaBytes).toBe(100)
    for(let i=0;i<50;i++)move(h,'undo')
    expect(h.state().source).toBe('x'.repeat(10));rejected(h.prepareUndo(h.state()),'noUndo')
    for(let i=0;i<50;i++)move(h,'redo')
    expect(h.state().source).toBe('x'.repeat(60));rejected(h.prepareRedo(h.state()),'noRedo')
  })
  it('range budget refuses excessive disjoint tiny edits before retaining metadata',()=>{
    const h=newHistory('a b c d',1,{maxRangesPerEntry:2,maxRangesTotal:2})
    const v=verified(h,[[0,1,'A'],[2,3,'B'],[4,5,'C']])
    rejected(h.prepareRecord(h.state(),'A B C d',receipt(h.state()),v),'deltaBudget')
    const p=verified(h,[[0,1,'A'],[2,3,'B']])
    record(h,'A B c d',{},2,p)
    record(h,'A B C d')
    expect(h.state().entryCount).toBe(1);expect(move(h,'undo').state.source).toBe('A B c d')
  })
  it('the provided proof count is budgeted before adjacent edits can collapse to one range',()=>{
    const h=newHistory('abc',9,{maxRangesPerEntry:2,maxRangesTotal:3}),s=h.state()
    const proof=verified(h,[[0,1,'A'],[1,2,'B'],[2,3,'C']])
    rejected(h.prepareRecord(s,'ABC',receipt(s),proof),'deltaBudget')
    rejected(h.prepareRecord(s,'ABC',receipt(s),{snapshot:proof.snapshot}),'sourceProof')
    expect(h.state()).toBe(s)
  })
  it('rejects invalid seed, limits and barrier without changing current state',()=>{
    expect(()=>new EditHistory({maxEntries:0})).toThrow()
    expect(()=>new EditHistory().seed('a',-1,'domain')).toThrow()
    expect(()=>new EditHistory().seed('a',0,'')).toThrow()
    const h=newHistory('a',3),s=h.state()
    rejected(h.barrier(s,'b',3,'unsupported'),'invalidRevision')
    rejected(h.barrier(s,'a',2,'unsupported'),'invalidRevision')
    rejected(h.barrier(s,'a',3,''),'invalidBarrier')
    expect(h.state()).toBe(s)
  })
  it('rejects a single insertion over the default actual 4MiB delta budget before storing history',()=>{
    const h=newHistory('x'),s=h.state(),after='x'+'z'.repeat(EDIT_HISTORY_LIMITS.maxDeltaBytes/2+1)
    rejected(h.prepareRecord(s,after,receipt(s)),'deltaBudget')
    expect(h.state()).toBe(s);expect(h.state().deltaBytes).toBe(0)
  })
})

describe('deterministic branching/revision property matrix',()=>{
  it.each(Array.from({length:16},(_,i)=>i+1))('seed %s: 250 random edits/undo/redo/segments agree with exact source oracle',seed=>{
    let rng=seed
    const pick=n=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return rng%n}
    const h=newHistory('A😀重复B')
    let model=[{text:h.state().source,id:h.state().stateId}],index=0,rev=0
    const modes=['wysiwyg','ir','sv']
    const alphabet=['a','b','😀','😃','重复','\n',' ']
    for(let i=0;i<250;i++){
      const op=pick(8),s=h.state()
      if(op===0&&index>0){index--;rev++;move(h,'undo')}
      else if(op===1&&index<model.length-1){index++;rev++;move(h,'redo')}
      else if(op===2){accepted(h.beginSegment(s))}
      else if(op===3){const b=accepted(h.barrier(s,s.source,rev,'unsupported owner'));model=[{text:b.source,id:b.stateId}];index=0}
      else{
        const chars=Array.from(s.source),start=pick(chars.length+1),end=start+pick(chars.length-start+1)
        const before=chars.slice(0,start).join(''),after=chars.slice(end).join('')
        const next=before+(op%2?alphabet[pick(alphabet.length)]:'')+after
        const mode=modes[pick(3)],same=next===s.source
        if(!same)rev+=1+pick(3)
        const n=record(h,next,{mode,before:sel(mode,before.length),after:sel(mode,Math.min(before.length,next.length))},rev)
        if(!same){model=model.slice(0,index+1);model.push({text:next,id:n.stateId});index++;
          if(model.length>51){model.shift();index--}}
      }
      const current=h.state()
      expect(current.source).toBe(model[index].text);expect(current.stateId).toBe(model[index].id)
      expect(current.sourceRevision).toBe(rev);expect(current.cursor).toBe(index)
      expect(current.canUndo).toBe(index>0);expect(current.canRedo).toBe(index<model.length-1)
      expect(current.entryCount).toBe(model.length-1)
      expect(current.deltaBytes).toBeLessThanOrEqual(EDIT_HISTORY_LIMITS.maxDeltaBytes)
    }
  })
})
