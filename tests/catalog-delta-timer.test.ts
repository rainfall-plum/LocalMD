import {beforeEach,afterEach,describe,expect,it,vi} from 'vitest'
import * as api from '../web/api'
import type {Entry,Catalog} from '../web/api'
const file=(docId:string,mtimeNs:string):Entry=>({docId,rootId:'notes',path:docId+'.md',access:'edit',mtimeNs,size:1})
const catalog:Catalog={roots:[{id:'notes',path:'D:/notes',access:'edit',online:true}], docs:[file('a','3'),file('b','2')]}
type Event=Entry&{type:string;instanceId:string;seq:number}
type Harness={catalog:Catalog;opened:boolean;loading:boolean;instance:string;seq:number;tabs:unknown[];update:()=>void;applyDelta:(d:Event)=>boolean;refresh:()=>Promise<void>}
let ws:Harness
const delta=(docId:string,seq:number,mtimeNs:string):Event=>({...file(docId,mtimeNs),type:'catalog.upsert',instanceId:'same',seq})
function setupTab(id:string){
  const checkCatalogEntry=vi.fn(),check=vi.fn()
  const tab={id,file:catalog.docs.find(d=>d.docId===id),checkCatalogEntry,check}
  ws.tabs.push(tab)
  return tab
}
beforeEach(async()=>{
  vi.useFakeTimers()
  vi.stubGlobal('window',{setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout})
  vi.stubGlobal('document',{title:''})
  vi.stubGlobal('history',{state:{}})
  const {workspace}=await import('../web/workspace')
  ws=new (workspace.constructor as unknown as {new():Harness})()
  ws.catalog={...catalog,docs:catalog.docs.slice()}
  ws.opened=true;ws.loading=true;ws.instance='same';ws.seq=0
})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals()})
describe('one catalog delta timer per coalescing window',()=>{
  it('collapses 100 repeated events for one ID, preserves exact unique receipt semantics and newest modification sort',()=>{
    const a=setupTab('a'),b=setupTab('b'),update=vi.spyOn(ws,'update')
    for(let i=1;i<=100;i++)expect(ws.applyDelta(delta('a',i,String(i+3)))).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    expect(ws.applyDelta(delta('b',101,'200'))).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(99);expect(update).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(update).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(0)
    expect(ws.catalog.docs.map(d=>[d.docId,d.mtimeNs])).toEqual([['b','200'],['a','103']])
    expect(a.checkCatalogEntry).toHaveBeenCalledExactlyOnceWith(file('a','103'),undefined)
    expect(b.checkCatalogEntry).toHaveBeenCalledExactlyOnceWith(file('b','200'),{instanceId:'same',seq:101})
    expect(ws.applyDelta(delta('a',102,'300'))).toBe(true)
    expect(vi.getTimerCount()).toBe(1);vi.advanceTimersByTime(100)
    expect(a.checkCatalogEntry).toHaveBeenLastCalledWith(file('a','300'),{instanceId:'same',seq:102})
  })
  it('full refresh cancels the old timer and a later batch receives its own full window',async()=>{
    const a=setupTab('a'),update=vi.spyOn(ws,'update')
    expect(ws.applyDelta(delta('a',1,'4'))).toBe(true);vi.advanceTimersByTime(20)
    expect(ws.applyDelta(delta('a',2,'5'))).toBe(true);vi.advanceTimersByTime(20)
    vi.spyOn(api,'api').mockResolvedValueOnce({...catalog,eventSeq:2,instanceId:'same',docs:[file('a','5'),file('b','2')]})
    await ws.refresh();expect(vi.getTimerCount()).toBe(0);expect(update).toHaveBeenCalledTimes(1)
    expect(a.check).toHaveBeenCalledTimes(1);expect(a.checkCatalogEntry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(10)
    expect(ws.applyDelta(delta('a',3,'6'))).toBe(true)
    vi.advanceTimersByTime(70);expect(update).toHaveBeenCalledTimes(1);expect(a.checkCatalogEntry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(29);expect(update).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1);expect(update).toHaveBeenCalledTimes(2)
    expect(a.checkCatalogEntry).toHaveBeenCalledExactlyOnceWith(file('a','6'),{instanceId:'same',seq:3})
  })
  it('unchanged path/access/classification guards still reject events that require a catalog refresh',()=>{
    for(const changed of [{path:'new.md'},{access:'read' as const},{userReadOnly:true},{userReadOnlyRevision:1},{generatedIndex:true as const},{generatedFolderId:'dir'},{generatedIndexIssue:'issue'},{rootId:'other'}]){
      expect(ws.applyDelta({...delta('a',1,'7'),...changed})).toBe(false)
    }
    expect(vi.getTimerCount()).toBe(0);expect(ws.catalog.docs).toEqual(catalog.docs)
  })
})
