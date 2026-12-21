import { expect, it, vi } from 'vitest'
import { generateContents } from '../web/outlineText'
import { spreadsheet } from '../editor/writing'
import { sorted } from '../web/treeOrder'
import { Leases } from '../src/leases'
import * as api from '../web/api'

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
