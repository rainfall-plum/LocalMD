import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import * as api from '../web/api'
import {BufferDoc,workspace as ws} from '../web/workspace'
const entry=(id:string):api.Entry=>({docId:id,rootId:'notes',path:id+'.md',access:'read',mtimeNs:'1',size:3})
const fileA=entry('a'),fileB=entry('b'),fileC=entry('c')
const snapshot=(text:string):api.Snapshot=>({access:'read',text,baseRev:'rev-'+text,drafts:[]})
const deferred=<T,>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve}}
const flushTasks=async()=>{for(let i=0;i<8;i++)await Promise.resolve()}
let doc:BufferDoc
let storage:Map<string,string>
beforeEach(()=>{
 storage=new Map()
 const local={getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v)}
 vi.stubGlobal('window',{setTimeout:()=>0,dispatchEvent:()=>true})
 vi.stubGlobal('document',{title:'',querySelector:()=>null,hidden:false})
 vi.stubGlobal('location',{href:'http://localhost/'})
 vi.stubGlobal('history',{state:{},replaceState(this:{state:unknown},s:unknown){this.state=s},pushState(this:{state:unknown},s:unknown){this.state=s}})
 vi.stubGlobal('localStorage',local);vi.stubGlobal('sessionStorage',local)
 ws.session={ui:{mode:'sv',documentLinks:false},save:{mode:'manual',draftDelayMs:1000,draftMaxWaitMs:5000},lease:{ttlSeconds:30,heartbeatSeconds:10}} as api.Session
 ws.catalog={roots:[{id:'notes',path:'D:/notes',online:true,access:'edit',folderId:'real-root'}],folders:[],docs:[fileA,fileB,fileC]}
 ws.modal=undefined;ws.closeReview=undefined;ws.directory=undefined;ws.modeReview=undefined
 ws.back=[];ws.forward=[];ws.closedFiles=[];ws.notice=undefined;ws.persistenceMode='direct';ws.leasesSuspended=false
 doc=new BufferDoc(fileA,snapshot('A'),false,'direct')
 doc.text='A latest';doc.seq=1;ws.active=doc;ws.tabs=[doc]
 vi.spyOn(doc,'settleForTransition').mockResolvedValue(true)
})
afterEach(()=>{if(ws.modeReview?.busy===false)ws.cancelModeReview();ws.tabs=[];ws.active=undefined;ws.persistenceMode='draft';vi.restoreAllMocks();vi.unstubAllGlobals()})
describe('direct workspace navigation',()=>{
 it('waits for acknowledged latest save, discards superseded target, commits only C',async()=>{
  const save=deferred<boolean>(),persist=vi.spyOn(doc,'persistForTransition').mockImplementation(async()=>{
   const ok=await save.promise;if(ok)doc.disk= snapshot(doc.text);return ok
  })
  const read=vi.spyOn(api,'readSnapshot').mockResolvedValue(snapshot('C'))
  const openedB=vi.fn(),openedC=vi.fn()
  const b=ws.open(fileB,false,openedB);await flushTasks()
  expect(persist).toHaveBeenCalledTimes(1);expect(read).not.toHaveBeenCalled()
  expect(ws.tabs).toEqual([doc]);expect(ws.active).toBe(doc);expect(doc.editorHold).toBeTruthy()
  const c=ws.open(fileC,false,openedC);expect(await b).toBe(false)
  save.resolve(true)
  expect(await c).toBe(true);await flushTasks()
  expect(persist).toHaveBeenCalledTimes(1);expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0][0]).toContain('c');expect(ws.active?.id).toBe('c');expect(ws.tabs).toHaveLength(1)
  expect(openedB).not.toHaveBeenCalled();expect(openedC).toHaveBeenCalledTimes(1)
  expect(ws.back).toEqual(['a']);expect(doc.editorHold).toBeUndefined()
 })
 it('save failure or missing target leave current editor, title, selection owner and navigation stack',async()=>{
  const save=vi.spyOn(doc,'persistForTransition').mockResolvedValueOnce(false).mockImplementation(async()=>{
   doc.disk=snapshot(doc.text);return true
  })
  const read=vi.spyOn(api,'readSnapshot').mockRejectedValue(Error('target unavailable'))
  const opened=vi.fn(),previousBack=ws.back,previousForward=ws.forward
  document.title='A'
  expect(await ws.open(fileB,false,opened)).toBe(false)
  expect(save).toHaveBeenCalledTimes(1);expect(read).not.toHaveBeenCalled()
  expect(ws.active).toBe(doc);expect(doc.text).toBe('A latest');expect(doc.editorHold).toBeUndefined()
  expect(await ws.open(fileB,false,opened)).toBe(false)
  expect(read).toHaveBeenCalledTimes(1);expect(ws.tabs).toEqual([doc]);expect(document.title).toBe('A')
  expect(ws.back).toBe(previousBack);expect(ws.forward).toBe(previousForward);expect(opened).not.toHaveBeenCalled()
  expect(doc.editorHold).toBeUndefined();expect(ws.navigationPending).toBe(false)
 })
 it('stale search result cannot open the new editor after saving current original; folder switch covers zero buffers',async()=>{
  vi.spyOn(doc,'persistForTransition').mockImplementation(async()=>{doc.disk=snapshot(doc.text);return true})
  vi.spyOn(api,'readSnapshot').mockResolvedValue(snapshot('newer target'))
  expect(await ws.jump(fileB,1,'outdated target','sv',0)).toBe(false)
  expect(ws.active).toBe(doc);expect(ws.tabs).toEqual([doc])
  expect(await ws.openFolder({root:'notes',path:'',folderId:'real-root'})).toBe(true)
  expect(ws.active).toBeUndefined();expect(ws.tabs).toEqual([]);expect(ws.currentFolder?.folderId).toBe('real-root')
  expect(ws.back).toEqual(['a'])
 })
 it('failed direct close keeps the only live document; successful close leaves actual empty workspace',async()=>{
  const save=vi.spyOn(doc,'persistForTransition').mockResolvedValueOnce(false).mockImplementation(async()=>{
   doc.disk=snapshot(doc.text);return true
  })
  ws.close(doc);await flushTasks();expect(ws.active).toBe(doc);expect(ws.tabs).toEqual([doc])
  expect(doc.editorHold).toBeUndefined()
  ws.close(doc);await flushTasks();expect(save).toHaveBeenCalledTimes(2)
  expect(ws.tabs).toEqual([]);expect(ws.active).toBeUndefined();expect(ws.closedFiles.map(x=>x.docId)).toEqual(['a'])
 })
 it('direct to draft retains only after exact new ordinary checkpoint; failed fork preserves direct',async()=>{
  const set=vi.spyOn(doc,'setPersistenceMode').mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  ws.dialog('settings')
  expect(await ws.requestMode('draft')).toBe(true);expect(ws.modeReview?.docs).toEqual([doc])
  expect(ws.modal).toBe('settings')
  expect(await ws.confirmModeReview({a:'retain'})).toBe(false);expect(ws.persistenceMode).toBe('direct')
  expect(ws.active).toBe(doc);expect(doc.editorHold).toBeTruthy();expect(ws.modal).toBe('settings')
  expect(await ws.confirmModeReview({a:'retain'})).toBe(true);expect(ws.persistenceMode).toBe('draft')
  expect(set).toHaveBeenCalledTimes(2);expect(ws.modeReview).toBeUndefined();expect(doc.editorHold).toBeUndefined()
  expect(doc.text).toBe('A latest');expect(ws.tabs).toEqual([doc]);expect(ws.modal).toBe('settings')
 })
 it('clean mode changes preserve the settings dialog through editor replacement in both directions',async()=>{
  ws.persistenceMode='draft'
  doc=new BufferDoc(fileA,snapshot('A'),false,'draft')
  ws.active=doc;ws.tabs=[doc]
  const generation=ws.editorMountGeneration
  vi.spyOn(api,'readSnapshot').mockResolvedValue(snapshot('A'))
  ws.dialog('settings')
  expect(await ws.requestMode('direct')).toBe(true)
  expect(ws.modeReview).toBeUndefined();expect(ws.modal).toBe('settings')
  expect(ws.active).not.toBe(doc);expect(ws.tabs).toEqual([ws.active]);expect(ws.active?.text).toBe('A')
  expect(ws.editorMountGeneration).toBe(generation+1)
  expect(await ws.requestMode('draft')).toBe(true)
  expect(ws.modeReview).toBeUndefined();expect(ws.modal).toBe('settings')
  expect(ws.persistenceMode).toBe('draft')
  expect(ws.editorMountGeneration).toBe(generation+1)
 })
 it('cancelling a dirty review preserves settings while document navigation still dismisses it',async()=>{
  ws.dialog('settings')
  expect(await ws.requestMode('draft')).toBe(true)
  expect(ws.modeReview?.docs).toEqual([doc]);expect(doc.editorHold).toBeTruthy()
  ws.cancelModeReview()
  expect(ws.modal).toBe('settings');expect(ws.modeReview).toBeUndefined()
  expect(ws.persistenceMode).toBe('direct');expect(doc.editorHold).toBeUndefined()
  vi.spyOn(doc,'persistForTransition').mockImplementation(async()=>{doc.disk=snapshot(doc.text);return true})
  vi.spyOn(api,'readSnapshot').mockResolvedValue(snapshot('B'))
  expect(await ws.open(fileB)).toBe(true);expect(ws.modal).toBeUndefined()
  expect(ws.active?.id).toBe('b')
 })
 it('a successful mode change does not retain non-settings document dialogs',async()=>{
  ws.dialog('history')
  vi.spyOn(doc,'setPersistenceMode').mockResolvedValue(true)
  expect(await ws.requestMode('draft')).toBe(true)
  expect(await ws.confirmModeReview({a:'retain'})).toBe(true)
  expect(ws.modal).toBeUndefined()
 })
})
