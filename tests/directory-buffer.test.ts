import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectoryBuffer, parentPath, folderKey, type DirectoryView } from '../web/directoryPageState'
const base=(more:Partial<DirectoryView>={}):DirectoryView=>({folderId:'folder-id',revision:'one',root:'a',path:'b',title:'b',writable:true,
  children:[{id:'1',name:'A.md',kind:'doc',path:'b/A.md',docId:'1'},{id:'2',name:'B.md',kind:'doc',path:'b/B.md',docId:'2'}],notes:[],...more})
const response=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}})
const setup=(v=base(),idle?:number)=>new DirectoryBuffer(v,()=>{},idle)
let network:ReturnType<typeof vi.fn>
beforeEach(()=>{network=vi.fn();vi.stubGlobal('fetch',network)})
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()})
describe('directory page notes',()=>{
  it('does not write on mount, untouched close, or empty edits; rejects non-child note keys',async()=>{
    const b=setup();b.edit('unknown','not a child');b.edit(null,'');b.edit('2','');expect(b.dirty).toBe(false)
    expect(await b.save()).toBe(true);b.dispose();expect(network).not.toHaveBeenCalled()
  })
  it('serializes only user notes keyed by stable child identity; no child names/paths/titles accepted in the payload',async()=>{
    const b=setup();b.edit(null,'# 开头');b.edit('1','A\n\nB\nC');b.edit('2','尾部\n');network.mockResolvedValue(response(base({revision:'two',notes:[{after:null,text:'# 开头'},{after:'1',text:'A\n\nB\nC'},{after:'2',text:'尾部\n'}]})))
    expect(await b.save()).toBe(true);const [url,opts]=network.mock.calls[0];expect(url).toBe('/api/library/directory-page')
    expect(opts.method).toBe('PUT');expect(JSON.parse(opts.body)).toEqual({root:'a',path:'b',revision:'one',notes:[{after:null,text:'# 开头'},{after:'1',text:'A\n\nB\nC'},{after:'2',text:'尾部\n'}]})
    expect(b.dirty).toBe(false)
  })
  it('does not write from read-only pages, denied roots, or during native composition',async()=>{
    for(const b of [setup(base({writable:false})),setup(base({writable:false,notice:'只读'}))]){
      b.edit(null,'no');await b.save();expect(b.dirty).toBe(false)
    }
    const b=setup();b.edit(null,'拼');b.composition(true);expect(await b.save()).toBe(false);b.dispose()
    expect(network).not.toHaveBeenCalled()
  })
  it('holds local text on HTTP rejection; no success notice, no silent retry or overwrite',async()=>{
    const b=setup();b.edit('1','本地草稿');network.mockResolvedValue(response({message:'版本已更改'},409))
    expect(await b.save()).toBe(false);expect(b.dirty).toBe(true);expect(b.text.get('1')).toBe('本地草稿');expect(b.error).toContain('版本已更改')
    expect(network).toHaveBeenCalledTimes(1)
  })
  it('merges a changed different slot, and rebinds to renamed child label without losing previous notes',async()=>{
    const b=setup();b.edit('1','local')
    network.mockResolvedValue(response(base({revision:'two',notes:[{after:'2',text:'remote'}],children:[{id:'1',name:'新名.md',kind:'doc',path:'b/新名.md'},base().children[1]]})))
    await b.refresh();expect(b.text.get('1')).toBe('local');expect(b.text.get('2')).toBe('remote');expect(b.data.children[0].name).toBe('新名.md');expect(b.dirty).toBe(true);expect(b.remote).toBeUndefined()
  })
  it('retains conflicted/removed slot and never guesses same-name replacement',async()=>{
    for(const change of [{notes:[{after:'1',text:'remote'}]},{children:[{...base().children[0],id:'different'}]}]){
      const b=setup();b.edit('1','local');network.mockResolvedValue(response(base({...change,revision:'two'})))
      await b.refresh();expect(b.text.get('1')).toBe('local');expect(b.writable).toBe(false);expect(b.remote).toBeDefined()
      expect(await b.save()).toBe(false);b.useDisk();expect(b.remote).toBeUndefined();expect(b.dirty).toBe(false)
    }
  })
  it('does not attach edits to a newly created directory at the same path',async()=>{
    const b=setup();b.edit(null,'old identity');network.mockResolvedValue(response(base({folderId:'replacement',revision:'two'})))
    await b.refresh();expect(b.data.folderId).toBe('folder-id');expect(b.writable).toBe(false);expect(b.text.get(null)).toBe('old identity');expect(await b.save()).toBe(false)
  })
  it('copies renamed directory location when identity matches; keeps read-only transitions recoverable',async()=>{
    const b=setup();b.edit(null,'本机');network.mockResolvedValue(response(base({path:'new',title:'new',writable:false})))
    await b.refresh({root:'a',path:'new'});expect(b.data.path).toBe('new');expect(b.writable).toBe(false);expect(b.text.get(null)).toBe('本机');expect(b.error).toContain('只读')
  })
  it('collapses repeated Save into one conditional write and cancels timers when disposed',async()=>{
    vi.useFakeTimers();const b=setup(base(),100);b.edit('1','once')
    let send!:(r:Response)=>void;network.mockReturnValue(new Promise<Response>(ok=>send=ok))
    const one=b.save(),two=b.save();b.edit('1','typed while saving');send(response(base({revision:'two',notes:[{after:'1',text:'once'}]})))
    await Promise.all([one,two]);expect(network).toHaveBeenCalledTimes(1);expect(b.text.get('1')).toBe('typed while saving');expect(b.dirty).toBe(true)
    b.edit(null,'another');b.dispose();await vi.advanceTimersByTimeAsync(1000);expect(network).toHaveBeenCalledTimes(1)
  })
  it('keeps notes typed during save if their child was removed before the response; recovery includes unplaced notes',async()=>{
    const b=setup();b.edit(null,'first');let send!:(r:Response)=>void
    network.mockReturnValue(new Promise<Response>(ok=>send=ok));const p=b.save();b.edit('1','只有这里含有的说明')
    send(response(base({revision:'two',children:[base().children[1]],notes:[{after:null,text:'first'}]})))
    expect(await p).toBe(false);expect(b.writable).toBe(false);expect(b.recoveryText()).toContain('只有这里含有的说明')
    expect(await b.save()).toBe(false);expect(network).toHaveBeenCalledTimes(1)
  })
  it('keeps the complete manual input if a successful response did not confirm every submitted change',async()=>{
    const b=setup();b.edit(null,'目录开头');b.edit('1','不应丢失')
    network.mockResolvedValue(response(base({revision:'two',notes:[{after:null,text:'目录开头'}]})))
    expect(await b.save()).toBe(false);expect(b.remote).toBeDefined();expect(b.dirty).toBe(true)
    expect(b.recoveryText()).toContain('不应丢失');expect(b.text.get(null)).toBe('目录开头')
  })
  it('will not replace a buffer if a successful response unexpectedly describes a different physical directory',async()=>{
    const b=setup();b.edit(null,'precious');network.mockResolvedValue(response(base({folderId:'new-id'})))
    expect(await b.save()).toBe(false);expect(b.dirty).toBe(true);expect(b.recoveryText()).toContain('precious');expect(b.writable).toBe(false)
  })
  it('preserves Windows separators, Unicode, duplicate leaf names and root identity in history',()=>{
    expect(parentPath('物理\\子目录\\原名.md')).toBe('物理/子目录');expect(parentPath('root.md')).toBe('')
    expect(folderKey({root:'一',path:'A'})).not.toBe(folderKey({root:'二',path:'A'}))
  })
})
