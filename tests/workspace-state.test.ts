import { expect, it, vi } from 'vitest'
import { generateContents } from '../web/outlineText'
import { spreadsheet } from '../editor/writing'
import { sorted } from '../web/treeOrder'
import { Leases } from '../src/leases'
import * as api from '../web/api'

it('separates lease expiry, live ownership and relocation without replacing another writer', async () => {
  let now = 1000
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    const l = new Leases(5000, () => {})
    const ordinary = (tabId: string) => {
      const grant = l.update('D','S',{action:'acquire',tabId})
      if (!grant.token || grant.epoch === undefined) throw Error('no grant')
      return {token:grant.token,epoch:grant.epoch}
    }
    const denied = (fn: () => unknown, code: string) =>
      expect(fn).toThrowError(expect.objectContaining({statusCode:423,code}))
    const a = ordinary('A')
    denied(() => ordinary('B'),'LEASE_BUSY')
    expect(l.check('D','S',a.token,a.epoch).tabId).toBe('A')
    now += 5001
    denied(() => l.check('D','S',a.token,a.epoch),'LEASE_LOST')
    const b = ordinary('B')
    denied(() => l.update('D','S',{action:'release',tabId:'A',token:a.token}),'LEASE_LOST')
    expect(l.check('D','S',b.token,b.epoch).tabId).toBe('B')
    l.update('D','S',{action:'release',tabId:'B',token:b.token})
    await l.reserve(['D'],async () => {
      denied(() => ordinary('C'),'FILE_MOVING')
      denied(() => l.update('D','S',{action:'takeover',tabId:'C'}),'FILE_MOVING')
    })
    expect(ordinary('C').epoch).toBeGreaterThan(b.epoch)
  } finally { clock.mockRestore() }
})


it('regenerates only its own TOC and ignores YAML and fenced examples',()=>{
  const text='---\ntitle: Example\n---\n# 文档\n## 小节\n~~~\n## 忽略\n~~~\n## 小节'
  const next=generateContents(text)
  expect(generateContents(next)).toBe(next)
  expect(next).toContain('(#小节-1)')
  expect(next).not.toContain('(#忽略)')
  expect(()=>generateContents(text+'\n<!-- localmd:toc:start -->')).toThrow()
})
it('converts rectangular clipboard data and escapes Markdown',()=>{
  expect(spreadsheet('A\tB\r\n1\t2|3\r\n')).toBe('| A | B |\n| --- | --- |\n| 1 | 2\\|3 |')
  expect(spreadsheet('A\tB\n1')).toBeUndefined()
})
it('sorts 100000 synthetic siblings with fresh entries at the end',()=>{
  const rows=Array.from({length:100000},(_,i)=>({depth:0,key:String(i)}))
  const order=rows.slice(1).reverse().map(item=>'d:'+item.key)
  const result=sorted(rows,{roots:order})
  expect(result[0].key).toBe('99999')
  expect(result.at(-1)?.key).toBe('0')
})
it('prevents takeover throughout relocation and unlocks after failure',async()=>{
  const leases=new Leases(5000,()=>{})
  const acquire=()=>leases.update('a','session',{action:'takeover',tabId:'tab'})
  await expect(leases.reserve(['a'],async()=>{
    await Promise.resolve()
    expect(acquire).toThrow(/正在移动/)
    throw Error('busy')
  })).rejects.toThrow('busy')
  expect(acquire()).toHaveProperty('token')
})
it('recursive generation and maintenance are mutually exclusive; a lost response causes only a catalogue refresh',async()=>{
  vi.stubGlobal('window',{setTimeout:()=>0})
  const {workspace:ws}=await import('../web/workspace')
  const old={catalog:ws.catalog,directoryMaintenanceBusy:ws.directoryMaintenanceBusy,notice:ws.notice,directoryGenerationReport:ws.directoryGenerationReport}
  try{
    ws.catalog={roots:[{id:'notes',path:'D:/notes',online:true,access:'edit',folderId:'root-id'}],folders:[{rootId:'notes',path:'Child',folderId:'real-child'}],docs:[]}
    const refresh=vi.spyOn(ws,'refresh').mockResolvedValue()
    const request=vi.spyOn(api,'api')
    const root={root:'notes',path:'',folderId:'root-id'}
    ws.setDirectoryMaintenanceBusy(true);await ws.generateIndex(root);expect(request).not.toHaveBeenCalled()
    ws.setDirectoryMaintenanceBusy(false)
    let finish!:(value:unknown)=>void
    request.mockReturnValueOnce(new Promise(r=>finish=r))
    const first=ws.generateIndex(root)
    expect(ws.generatingDirectory()).toBe(true)
    await ws.generateIndex({root:'notes',path:'Child',folderId:'real-child'})
    expect(request).toHaveBeenCalledTimes(1)
    finish({generated:true,indexDocId:'idx',createdCount:2,skippedCount:1,complete:false,failures:[{root:'notes',path:'Blocked',code:'COLLISION',message:'已有普通文档'}]})
    await first;expect(ws.generatingDirectory()).toBe(false)
    expect(ws.notice?.error).toBe(true);expect(ws.notice?.text).toContain('生成 2 个，跳过 1 个，失败 1 个')
    expect(ws.directoryGenerationReport?.folderId).toBe('root-id')
    expect(refresh).toHaveBeenCalledTimes(1)
    request.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await ws.generateIndex(root)
    expect(request).toHaveBeenCalledTimes(2);expect(refresh).toHaveBeenCalledTimes(2)
    expect(ws.notice?.text).toContain('结果暂未确认');expect(ws.notice?.text).toContain('不会自动重试')
  }finally{Object.assign(ws,old);vi.restoreAllMocks();vi.unstubAllGlobals()}
})
it('a newly classified generated index cannot become an ordinary editor during an in-flight open',async()=>{
  vi.stubGlobal('window',{setTimeout:()=>0})
  vi.stubGlobal('location',{href:'http://localhost/'})
  vi.stubGlobal('document',{title:''})
  const history={state:{} as Record<string,unknown>,replaceState(state:Record<string,unknown>){this.state=state},pushState(state:Record<string,unknown>){this.state=state}}
  vi.stubGlobal('history',history)
  const {workspace:ws}=await import('../web/workspace')
  const old={tabs:ws.tabs,active:ws.active,catalog:ws.catalog,directory:ws.directory,session:ws.session}
  try{
    ws.session={ui:{mode:'sv',documentLinks:false}} as api.Session
    ws.tabs=[];ws.active=undefined;ws.directory=undefined
    const file:api.Entry={docId:'index',path:'Project/Project.md',rootId:'notes',access:'read',mtimeNs:'1',size:0}
    ws.catalog={roots:[{id:'notes',path:'D:/notes',online:true,access:'edit',folderId:'root-id'}],folders:[{rootId:'notes',path:'Project',folderId:'real-dir'}],docs:[file]}
    let resolve!:(disk:api.Snapshot)=>void
    const fetch=vi.spyOn(api,'readSnapshot').mockReturnValueOnce(new Promise(r=>resolve=r))
    const pending=ws.open(file)
    ws.catalog={...ws.catalog,docs:[{...file,generatedIndex:true,generatedFolderId:'real-dir'}]}
    resolve({text:'links only',access:'read',baseRev:'1',drafts:[]})
    expect(await pending).toBe(true)
    expect(ws.currentFolder?.folderId).toBe('real-dir');expect(ws.tabs).toEqual([]);expect(ws.active).toBeUndefined()
    expect(await ws.open(file)).toBe(true);expect(fetch).toHaveBeenCalledTimes(1)
    expect(ws.tabs).toEqual([])
  }finally{
    Object.assign(ws,old);vi.restoreAllMocks();vi.unstubAllGlobals()
  }
})
it('ignores a delayed open after later navigation, composition or an upload',async()=>{
  vi.stubGlobal('window',{setTimeout:()=>0})
  vi.stubGlobal('location',{href:'http://localhost/'})
  vi.stubGlobal('document',{title:''})
  try{
    const {workspace:ws}=await import('../web/workspace')
    ws.session={ui:{mode:'sv',documentLinks:false}} as api.Session
    const a:api.Entry={docId:'a',path:'A.md',rootId:'notes',access:'read',mtimeNs:'1',size:0}
    const disk:api.Snapshot={access:'read',text:'test',drafts:[],baseRev:'1'}
    const mock=vi.spyOn(api,'readSnapshot').mockResolvedValue(disk)
    for(const mode of ['new','compose','upload']){
      let resolve!:(disk:api.Snapshot)=>void
      const promise=new Promise<api.Snapshot>(done=>{resolve=done})
      mock.mockReturnValueOnce(promise)
      const pending=ws.open(a)
      if(mode==='new')expect(await ws.open({...a,docId:'b',path:'B.md'})).toBe(true)
      else if(mode==='compose')ws.active!.composing=true
      else ws.active!.uploading=1
      resolve(disk)
      expect(await pending).toBe(false)
      expect(ws.tabs.map(d=>d.id)).toEqual(['b'])
      ws.active!.composing=false
      ws.active!.uploading=0
    }
  }finally{vi.restoreAllMocks();vi.unstubAllGlobals()}
})
