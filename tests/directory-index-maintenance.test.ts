import {describe,expect,it,vi} from 'vitest'
import {DirectoryIndexMaintenance,splitIndexFailures,type DirectoryIndexResult} from '../web/directoryIndexMaintenance'
const done:DirectoryIndexResult={createdCount:2,updatedCount:4,skippedCount:3,failedCount:0,conflictCount:0,failuresTruncated:false,failures:[],complete:true}
const deferred=<T,>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return {promise,resolve}}
const describeError=(e:unknown)=>String(e)
describe('directory index maintenance receipt',()=>{
  it('keeps running and confirmed receipts across category mounts, preventing duplicate requests',async()=>{
    const request=deferred<DirectoryIndexResult>(),refresh=deferred<void>(),send=vi.fn(()=>request.promise),reload=vi.fn(()=>refresh.promise),exclusive=vi.fn()
    const state=new DirectoryIndexMaintenance(send,reload,describeError,exclusive)
    const updates=vi.fn(),unsub=state.subscribe(updates)
    const operation=state.run()
    expect(state.snapshot()).toEqual({kind:'running'})
    expect(exclusive.mock.calls).toEqual([[true]])
    unsub() // closes Settings, does not cancel or reset the action
    await state.run()
    expect(send).toHaveBeenCalledTimes(1)
    request.resolve(done)
    await vi.waitFor(()=>expect(state.snapshot()).toMatchObject({kind:'result',catalog:'refreshing'}))
    expect(updates).toHaveBeenCalledTimes(1)
    await state.run()
    expect(send).toHaveBeenCalledTimes(1)
    refresh.resolve()
    await operation
    expect(state.snapshot()).toEqual({kind:'result',result:done,catalog:'ready'})
    expect(exclusive.mock.calls).toEqual([[true],[false]])
  })
  it('separates conflict and non-conflict failures using aggregate totals even if details are truncated',async()=>{
    const result={...done,complete:false,failedCount:73,conflictCount:40,failuresTruncated:true,
      failures:Array.from({length:50},(_,i)=>({root:'fixture',path:'file'+i,code:'INDEX_OCCUPIED',message:'reason'}))}
    const state=new DirectoryIndexMaintenance(async()=>result,async()=>{},describeError)
    await state.run()
    expect(state.snapshot()).toEqual({kind:'result',result,catalog:'ready'})
    expect(splitIndexFailures(result)).toEqual({conflicts:40,failed:33})
  })
  it('reports unknown mutation outcome instead of fabricating success and supports explicit retry',async()=>{
    const send=vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(done),reload=vi.fn()
    const state=new DirectoryIndexMaintenance(send,reload,describeError)
    await state.run()
    expect(state.snapshot()).toMatchObject({kind:'unconfirmed',message:expect.stringContaining('Failed to fetch')})
    expect(reload).toHaveBeenCalledTimes(1)
    await state.run()
    expect(send).toHaveBeenCalledTimes(2)
    expect(state.snapshot()).toEqual({kind:'result',result:done,catalog:'ready'})
  })
  it('retries only catalogue read after an unknown mutation reply and failed read',async()=>{
    const send=vi.fn().mockRejectedValue(Error('response lost')),reload=vi.fn().mockRejectedValueOnce(Error('temporarily offline')).mockResolvedValueOnce(undefined)
    const state=new DirectoryIndexMaintenance(send,reload,describeError)
    await state.run()
    expect(state.snapshot()).toMatchObject({kind:'unconfirmed',catalog:'failed'})
    await state.retryCatalog()
    expect(state.snapshot()).toMatchObject({kind:'unconfirmed',catalog:'ready'})
    expect(send).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(2)
  })
  it('does not resend a confirmed update if only its catalog refresh failed',async()=>{
    const send=vi.fn().mockResolvedValue(done),reload=vi.fn().mockRejectedValueOnce(Error('catalog read interrupted')).mockResolvedValueOnce(undefined)
    const state=new DirectoryIndexMaintenance(send,reload,describeError)
    await state.run()
    expect(state.snapshot()).toEqual({kind:'result',result:done,catalog:'failed'})
    await state.retryCatalog()
    expect(reload).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledTimes(1)
    expect(state.snapshot()).toEqual({kind:'result',result:done,catalog:'ready'})
  })
  it.each([{...done,createdCount:-1},{...done,failedCount:1},{...done,conflictCount:1},{...done,failuresTruncated:true},{...done,failures:[{root:'a',path:'b'}]}])
    ('rejects inconsistent or malformed receipts and only refreshes the catalogue (%j)',async result=>{
      const reload=vi.fn(),state=new DirectoryIndexMaintenance(async()=>result,reload,describeError)
      await state.run()
      expect(state.snapshot()).toMatchObject({kind:'unconfirmed'})
      expect(reload).toHaveBeenCalledTimes(1)
    })
})
