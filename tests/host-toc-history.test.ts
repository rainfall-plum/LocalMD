import {expect,it} from 'vitest'
import {HistoryShadow} from '../editor/history-shadow'
import type {NativeHistoryReceipt,NativeHistoryStep,NativeHistoryState} from '../editor/native-history'

const src=(source:string,sourceRevision:number,epoch=1)=>({source,sourceRevision,epoch,mode:'sv' as const})
const select=(offset:number)=>({kind:'source' as const,mode:'sv' as const,anchor:offset,focus:offset})
const step=(id:number):NativeHistoryStep=>({instance:1,generation:0,id,mode:'sv'})
const state=(current:NativeHistoryStep,nextUndo:NativeHistoryStep|null):NativeHistoryState=>({instance:1,generation:0,current,nextUndo,nextRedo:null,mode:'sv',undoDepth:nextUndo?1:0,redoDepth:0,canUndo:!!nextUndo,canRedo:false,pending:false})

it('explicit host TOC entry is independently reversible before earlier native typing',()=>{
 const h=new HistoryShadow(),a=src('# H\n\nBody\n',1),b=src('# HX\n\nBody\n',2),c=src('# HX\n\n<!-- localmd:toc:start -->\n\n- [HX](#hx)\n\n<!-- localmd:toc:end -->\n\nBody\n',3,2)
 h.seed('synthetic-toc-doc',a)
 h.captureBefore(a,()=>select(3))
 h.flush(b,()=>select(4))
 const receipt:NativeHistoryReceipt={kind:'snapshot',origin:'scheduled',classification:'projectionChanged',before:state(step(1),null),after:state(step(2),step(1)),step:step(2)}
 h.receipt(receipt,b,()=>select(4))
 expect(h.state()?.entryCount).toBe(1)
 expect(h.recordHostToc({...b,sourceRevision:99},c,select(4))).toBe(false)
 expect(h.state()?.source).toBe(b.source)
 expect(h.recordHostToc(b,c,select(4))).toBe(true)
 expect(h.state()).toMatchObject({source:c.source,entryCount:2,cursor:2})
 const toc=h.prepare('undo',c)
 expect(toc?.ok).toBe(true)
 if(!toc?.ok)throw Error('missing TOC undo')
 expect(toc.plan.source).toBe(b.source)
 const restored=src(b.source,4,3)
 expect(h.commitReplay(toc.plan,restored)).toBe(true)
 const typed=h.prepare('undo',restored)
 expect(typed?.ok).toBe(true)
 if(!typed?.ok)throw Error('lost prior typing')
 expect(typed.plan.source).toBe(a.source)
 const original=src(a.source,5,4)
 expect(h.commitReplay(typed.plan,original)).toBe(true)
 const redo=h.prepare('redo',original)
 expect(redo?.ok).toBe(true)
 if(!redo?.ok)throw Error('lost redo')
 expect(redo.plan.source).toBe(b.source)
})
