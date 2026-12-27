import {describe,it,expect,vi} from 'vitest'
import {NativeHistoryTracker,classifyNativeHistoryPush,emitNativeHistory,nativeHistoryAllowed,nativeHistoryBoundary,nativeHistoryAvailability,type NativeHistoryHooks} from '../editor/native-history'

describe('native history receipt identity (not source proof)',()=>{
  it('marks a true initial step; tracks actual stack endpoints only',()=>{
    const t=new NativeHistoryTracker(),seed:object=[],edit:object=[1]
    t.reset()
    const empty=t.state('wysiwyg',[],[],true)
    expect(empty).toMatchObject({current:null,nextUndo:null,nextRedo:null,undoDepth:0,redoDepth:0,canUndo:false,canRedo:false,pending:true})
    const initial=t.state('wysiwyg',[seed],[],false)
    expect(classifyNativeHistoryPush(empty,[[1,'seed']])).toBe('seed')
    const pushed=t.state('wysiwyg',[seed,edit],[],false)
    expect(pushed.nextUndo).toBe(initial.current)
    expect(pushed.current).not.toBe(initial.current)
    expect(pushed).toMatchObject({undoDepth:1,redoDepth:0,canUndo:true,canRedo:false})
    expect(Object.isFrozen(pushed)).toBe(true);expect(Object.isFrozen(pushed.current)).toBe(true)
    expect(classifyNativeHistoryPush(initial,[[0,'a'],[-1,'X']])).toBe('projectionChanged')
  })
  it('keeps step identity through pop/redo and in-place seed caret replacement',()=>{
    const t=new NativeHistoryTracker(),seed=[1],a=[2],b=[3]
    t.reset()
    const full=t.state('ir',[seed,a,b],[],false)
    const undo=t.state('ir',[seed,a],[b],false)
    expect(undo.current).toBe(full.nextUndo);expect(undo.nextRedo).toBe(full.current)
    const empty=t.state('ir',[seed],[b,a],false)
    seed[0]=123 // native recordFirstPosition changes the bookmark in place
    const bookmark=t.state('ir',[seed],[b,a],false)
    expect(bookmark.current).toBe(empty.current)
    expect(bookmark.nextRedo).toBe(undo.current)
    const redo=t.state('ir',[seed,a,b],[],false)
    expect(redo.current).toBe(full.current)
  })
  it('separates reset generations, owners, and action identities',()=>{
    const t=new NativeHistoryTracker(),other=new NativeHistoryTracker(),p=[] as object[]
    t.reset();other.reset()
    const a=t.state('sv',[p],[],false),b=other.state('sv',[p],[],false)
    expect(a.instance).not.toBe(b.instance)
    expect(a.current).not.toBe(b.current)
    const first=t.action('sv','undo'),second=t.action('sv','undo')
    expect(first).not.toBe(second);expect(first.id).not.toBe(second.id)
    t.reset();const again=t.state('sv',[p],[],false)
    expect(again.generation).toBe(a.generation+1);expect(again.current).not.toBe(a.current)
    expect(again.current?.id).not.toBe(a.current?.id)
  })
  it('bounded stack truncation and branch ids do not alias old steps',()=>{
    const t=new NativeHistoryTracker(),stack=Array.from({length:50},()=>[] as object[])
    t.reset();const a=t.state('wysiwyg',stack,[],false)
    const b=t.state('wysiwyg',[...stack.slice(1),[]],[],false)
    expect(b.undoDepth).toBe(49);expect(b.nextUndo).toBe(a.current)
    expect(b.current).not.toBe(a.current)
    const u=t.state('wysiwyg',stack,[[]],false),branch=t.state('wysiwyg',[...stack.slice(0,49),[]],[],false)
    expect(branch.redoDepth).toBe(0);expect(branch.current).not.toBe(u.current);expect(branch.current).not.toBe(u.nextRedo)
  })
  it('classifies only the already observed unambiguous bookmark-shaped diff as a candidate',()=>{
    const t=new NativeHistoryTracker(),before=t.state('ir',[[]],[],false)
    expect(classifyNativeHistoryPush(before,[[0,'text'],[1,'<wbr>'],[0,'other'],[-1,'<wbr>']])).toBe('bookmarkOnlyCandidate')
    expect(classifyNativeHistoryPush(before,[[-1,'<wbr>']])).toBe('bookmarkOnlyCandidate')
    expect(classifyNativeHistoryPush(before,[[1,'<wbr>'],[1,'<wbr>']])).toBe('projectionChanged')
    expect(classifyNativeHistoryPush(before,[[1,'<w'],[0,'b'],[1,'r>']])).toBe('projectionChanged')
    expect(classifyNativeHistoryPush(before,[[1,'<wbr>text']])).toBe('projectionChanged')
    expect(classifyNativeHistoryPush(before,[[1,' class="preview"']])).toBe('projectionChanged')
  })
  it('absent hooks delegate; optional guard can explicitly refuse before mutation',()=>{
    const owner={},state=new NativeHistoryTracker().state('sv',[],[],true)
    expect(nativeHistoryAllowed(owner,'undo',state)).toBe(true)
    const allow=vi.fn(()=>false),boundary=vi.fn(),availability=vi.fn(()=>({redo:true}))
    vi.stubGlobal('window',{localNativeHistory:{allow,boundary,availability} satisfies NativeHistoryHooks})
    try{
      expect(nativeHistoryAllowed(owner,'undo',state)).toBe(false)
      expect(allow).toHaveBeenCalledOnce();expect(allow).toHaveBeenCalledWith(owner,'undo',state)
      nativeHistoryBoundary(owner,'redo',state);expect(boundary).toHaveBeenCalledOnce()
      expect(nativeHistoryAvailability(owner,state)).toEqual({redo:true})
    }finally{vi.unstubAllGlobals()}
  })
  it('receipt failure is observational while guard failure is closed',()=>{
    const t=new NativeHistoryTracker(),before=t.state('sv',[],[],false),after=t.state('sv',[[]],[],false),owner={}
    const err=new Error('fixture'),log=vi.spyOn(console,'error').mockImplementation(()=>{})
    vi.stubGlobal('window',{localNativeHistory:{receipt:()=>{throw err},allow:()=>{throw err}} satisfies NativeHistoryHooks})
    try{
      expect(()=>emitNativeHistory(owner,{kind:'snapshot',origin:'initial',classification:'seed',before,after,step:after.current!})).not.toThrow()
      expect(nativeHistoryAllowed(owner,'undo',before)).toBe(false);expect(log).toHaveBeenCalledTimes(2)
    }finally{vi.unstubAllGlobals();log.mockRestore()}
  })
})
