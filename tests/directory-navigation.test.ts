import { afterEach, describe, expect, it, vi } from 'vitest'
import { locateFolder, readRememberedFolder, type DirectoryView } from '../web/directoryPageState'
import type { Catalog } from '../web/api'
const old={root:'library',path:'Empty',folderId:'stable-A'}
const view=(path:string,folderId:string):DirectoryView=>({path,folderId,root:'library',title:path,revision:'rev',writable:true,children:[],notes:[]})
const item=(path:string,folderId:string,rootId='library')=>({rootId,path,folderId})
const catalog=(...folders:NonNullable<Catalog['folders']>):Catalog=>({docs:[],roots:[],folders})
const response=(x:unknown,status=200)=>new Response(JSON.stringify(x),{status})
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()})
describe('folder history does not trust a recycled name',()=>{
  it('normal navigation reads a known physical folder without another full catalogue GET',async()=>{
    const fetch=vi.fn().mockResolvedValue(response(view('Renamed','stable-A')));vi.stubGlobal('fetch',fetch)
    const r=await readRememberedFolder(old,catalog(item('Renamed','stable-A')))
    expect(r.path).toBe('Renamed');expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('recovers after a catalogue lag and keeps the old ID even if the previous path now belongs to another directory',async()=>{
    const fetch=vi.fn().mockResolvedValueOnce(response(view('Empty','replacement')))
      .mockResolvedValueOnce(response(catalog(item('Empty','replacement'),item('Renamed','stable-A'))))
      .mockResolvedValueOnce(response(view('Renamed','stable-A')))
    vi.stubGlobal('fetch',fetch)
    expect((await readRememberedFolder(old,catalog(item('Empty','stable-A')))).folderId).toBe('stable-A')
    expect(fetch.mock.calls.map(c=>c[0])).toEqual(['/api/library/directory-page?root=library&path=Empty','/api/catalog','/api/library/directory-page?root=library&path=Renamed'])
  })
  it('waits for a short watcher gap without treating a new empty folder as the prior object',async()=>{
    vi.useFakeTimers()
    const fetch=vi.fn().mockResolvedValueOnce(response({message:'gone'},404))
      .mockResolvedValueOnce(response(catalog()))
      .mockResolvedValueOnce(response(view('Empty','replacement')))
      .mockResolvedValueOnce(response(catalog(item('Renamed','stable-A'))))
      .mockResolvedValueOnce(response(view('Renamed','stable-A')))
    vi.stubGlobal('fetch',fetch)
    const job=readRememberedFolder(old,catalog())
    await vi.advanceTimersByTimeAsync(500)
    expect((await job).path).toBe('Renamed');expect(fetch).toHaveBeenCalledTimes(5)
  })
  it('never opens a replacement or a similarly named folder from another root, even after bounded retries',async()=>{
    vi.useFakeTimers()
    const fetch=vi.fn((url:string)=>Promise.resolve(response(url==='/api/catalog'?
      catalog(item('Empty','new'),item('Renamed','stable-A','other')):view('Empty','new'))))
    vi.stubGlobal('fetch',fetch)
    const verified=expect(readRememberedFolder(old,catalog())).rejects.toThrow('无法确认历史目录')
    await vi.advanceTimersByTimeAsync(5000);await verified
    expect(fetch).toHaveBeenCalledTimes(9)
  })
  it('does not retry credential or network failures',async()=>{
    const fetch=vi.fn().mockResolvedValue(response({message:'unauthorized'},401));vi.stubGlobal('fetch',fetch)
    await expect(readRememberedFolder(old,catalog())).rejects.toHaveProperty('status',401)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('abort after path failure does not clear the existing view or keep retrying',async()=>{
    vi.useFakeTimers()
    const ctrl=new AbortController(),fetch=vi.fn().mockImplementation((url:string)=>Promise.resolve(response(url==='/api/catalog'?catalog():view('Empty','new'))))
    vi.stubGlobal('fetch',fetch)
    const checked=expect(readRememberedFolder(old,catalog(),ctrl.signal)).rejects.toHaveProperty('name','AbortError')
    await vi.advanceTimersByTimeAsync(10);ctrl.abort();await vi.advanceTimersByTimeAsync(4000);await checked
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(3)
  })
  it('does not infer identity from a same-name managed document in another root',()=>{
    expect(locateFolder({...old,indexDocId:'001'}, {...catalog(),docs:[{docId:'001',rootId:'another',path:'X/Index.md',directoryPage:true,size:0,mtimeNs:'1',access:'edit'}]})).toEqual({...old,indexDocId:'001'})
  })
})
