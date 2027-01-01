// Actual built owner service. Clipboard bytes observed by native Ctrl+V
// into a separate page rather than by clipboard.readText or API mutation.
import assert from 'node:assert/strict'
import {createServer as http} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,mkdir,readFile,rm,writeFile,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import {parse as parseYaml} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
import {fixtureWriteLease} from './browser-fixture-write-lease.mjs'

const dir=await mkdtemp(path.join(tmpdir(),'localmd-portable-copy-')),notes=path.join(dir,'notes')
const fold='- `lmd:toggle` Fold title\n  - nested **text**\n  - ![img](./picture.png)'
const ordered='1. P\n   1. C<!-- localmd:ol:a -->\n   2. D'
const literal='```markdown\n- `lmd:toggle` literal\n  - child\n<!-- localmd:ol:a -->\n```'
const source='# Heading {my-id}\n\n'+fold+'\n\n'+ordered+'\n\n'+literal+'\n\n[Jump](#my-id)\n'
const expected=source.replace(fold,fold.replace('`lmd:toggle` ','')).replace(ordered,ordered.replace('<!-- localmd:ol:a -->',''))
let api,browser,receiver,servicePort;let cleanup=false
const steps=[],errors=[],writes=[]
const bounded=(promise,label,ms=12000)=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error(label+' timed out')),ms)
  Promise.resolve(promise).then(value=>{clearTimeout(timer);resolve(value)},error=>{clearTimeout(timer);reject(error)})
})
try{
  await mkdir(notes);const readonly=path.join(dir,'readonly');await mkdir(readonly);const readonlyDisk=path.join(readonly,'Only.md');await writeFile(readonlyDisk,fold+'\n');
  const disk=path.join(notes,'Export.md');await writeFile(disk,source)
  const before=(await stat(disk)).mtimeMs
  receiver=http((q,s)=>{s.setHeader('Content-Type','text/html');s.end('<textarea aria-label="Clipboard witness"></textarea>')}).listen(0,'127.0.0.1');await once(receiver,'listening')
  const portServer=http().listen(0,'127.0.0.1');await once(portServer,'listening');const port=portServer.address().port;servicePort=port;await new Promise(ok=>portServer.close(ok))
  // The real loader is Windows-specific. Only this synthetic Linux fixture
  // constructs its own test config; no product validation is altered.
  const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parseYaml(await readFile('localmd.example.yaml','utf8'))
  cfg.roots=[{id:'notes',path:notes,access:'edit'},{id:'readonly',path:readonly,access:'read'}]
  Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
  cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(dir,'shares.yaml')
  await writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
  cfg.server.port=port;cfg.ui.mode='sv';cfg.save.mode='manual'
  api=await createServer(cfg);await api.app.listen({host:'127.0.0.1',port})
  const origin='http://127.0.0.1:'+port
  browser=await chromium.launch({...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
  const ctx=await browser.newContext({viewport:{width:1366,height:900}})
  let delayWorker=false,failWorker=false,heldResolve,workerRequestResolve
  const workerHeld=()=>new Promise(ok=>{workerRequestResolve=ok})
  await ctx.route('**/assets/lute.min-*.js',async route=>{
    if(failWorker){await route.abort();return}
    if(delayWorker){
      await new Promise(ok=>{heldResolve=ok;workerRequestResolve?.()})
    }
    await route.continue()
  })
  await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin})
  const p=await ctx.newPage(),out=await ctx.newPage()
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(r.method()==='PUT'&&r.url().includes('/content'))writes.push(r.url())})
  p.setDefaultTimeout(12000);await out.goto('http://127.0.0.1:'+receiver.address().port)
  const sink=out.getByRole('textbox',{name:'Clipboard witness'}),paste=async()=>{
    await out.bringToFront();await sink.fill('');await sink.click();await out.keyboard.press('Control+v')
    const value=await sink.inputValue();await p.bringToFront();return value
  }
  await p.bringToFront();await p.goto(api.ticket())
  const b=name=>p.getByRole('button',{name,exact:true}),frame=p.frameLocator('iframe.lmd-editor')
  await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await fixtureWriteLease(p,frame,frame.locator('textarea.vditor-sv:visible:not([readonly])'))
  const toast=p.locator('.workspace-toast')
  async function menuCopy(label,wanted){
    if(await toast.isVisible())await toast.getByRole('button',{name:'关闭提示'}).click().catch(()=>{})
    await b('更多').click();await p.getByRole('menuitem',{name:label,exact:true}).click()
    // Wait for async Worker conversion while focus remains on source page.
    await toast.filter({hasText:wanted}).waitFor()
    return paste()
  }
  assert.equal(await menuCopy('复制 Markdown 内容','已复制 Markdown 内容'),expected,'portable document button must execute structural converter')
  assert.equal(await menuCopy('复制原文','已复制原文'),source,'raw copy stays exact')
  steps.push('document portable vs raw; fold, OL, fenced marker, heading and image links')
  failWorker=true
  try{assert.equal(await menuCopy('复制 Markdown 内容','部分本机格式无法确认'),source,'failed Worker asset preserves raw text and warns')}
  finally{failWorker=false}
  steps.push('real Worker load failure returns raw text with visible warning')
  // Hold just the converter's static local JS response; the editor at
  // this point is the real production iframe with its own parser loaded.
  // A newer real Ctrl+C in the iframe must defeat the older pending copy.
  delayWorker=true
  const held=workerHeld(),workerStarted=p.waitForEvent('worker')
  await b('更多').click();await p.getByRole('menuitem',{name:'复制 Markdown 内容',exact:true}).click()
  const worker=await workerStarted
  const workerClosed=new Promise(ok=>worker.once('close',ok))
  await bounded(held,'converter asset route')
  const raceArea=frame.locator('textarea.vditor-sv:visible')
  try{
    await raceArea.focus();await raceArea.press('Control+Home');await raceArea.press('Shift+End')
    const cancelAt=performance.now()
    await p.keyboard.press('Control+c')
    // Cancellation must release the old worker while its import is still
    // blocked, not only after returning from a stale conversion.
    await bounded(workerClosed,'stale worker terminated before asset release',1800)
    console.log('native copy cancels blocked worker ms:',(performance.now()-cancelAt).toFixed(1))
  }finally{delayWorker=false;heldResolve?.()}
  // Wait for the old conversion's terminal response/termination. Then
  // verify actual OS clipboard with a separate real paste.
  await bounded(workerClosed,'worker termination')
  assert.equal(await paste(),'# Heading {my-id}','newer iframe Ctrl+C survives delayed host Worker')
  steps.push('newer iframe clipboard intent cancels delayed host conversion')
  // The toolbar's explicit raw copy is another owner of the global copy
  // intent. It must terminate a superseded proof, but preserve raw bytes.
  delayWorker=true
  try{
    const heldAgain=workerHeld(),startedAgain=p.waitForEvent('worker')
    await b('更多').click();await p.getByRole('menuitem',{name:'复制 Markdown 内容',exact:true}).click()
    const stale=await startedAgain,closedAgain=new Promise(ok=>stale.once('close',ok))
    await bounded(heldAgain,'second converter held')
    const newerAt=performance.now()
    assert.equal(await menuCopy('复制原文','已复制原文'),source)
    await bounded(closedAgain,'raw copy cancels blocked worker',1800)
    console.log('explicit raw copy and worker cancellation ms:',(performance.now()-newerAt).toFixed(1))
  }finally{delayWorker=false;heldResolve?.()}
  steps.push('newer explicit raw clipboard intent cancels blocked host conversion')
  await b('设置').click()
  const dlg=p.getByRole('dialog',{name:'设置',exact:true})
  await dlg.getByRole('tab',{name:'编辑与保存',exact:true}).click()
  const sw=dlg.getByRole('switch',{name:'块状编辑',exact:true})
  if(await sw.getAttribute('aria-checked')!=='true')await sw.click()
  await dlg.getByRole('button',{name:'关闭对话框'}).click()
  const launch=frame.getByRole('button',{name:'块操作',exact:true}),rows=frame.getByRole('listbox',{name:'文档块'}).getByRole('option')
  // In source mode select the whole list block, including nested content.
  await launch.click();const foldRow=rows.filter({hasText:'Fold title'});await foldRow.click()
  await frame.getByRole('button',{name:'复制选中的块',exact:true}).click()
  assert.equal(await paste(),fold.replace('`lmd:toggle` ',''),'panel button portable')
  // A different explicit action reopens the panel when cross-page focus
  // resets it; keyboard copy in LocalMD must retain exact fold markers.
  if(!(await foldRow.isVisible()))await launch.click()
  await foldRow.click();await p.keyboard.press('Control+c')
  assert.equal(await paste(),fold,'panel Ctrl+C raw')
  if(!(await foldRow.isVisible()))await launch.click()
  await foldRow.click();await frame.getByRole('button',{name:'复制所选块原文',exact:true}).click()
  assert.equal(await paste(),fold,'panel raw button exact')
  steps.push('block portable button, raw Ctrl+C/raw button')
  // Dirty source is observed in the current buffer, not re-read from disk.
  const area=frame.locator('textarea.vditor-sv:visible')
  await area.focus();await area.press('Control+End');await area.press('Enter');await p.keyboard.insertText('UNSAVED_EXPORT_VALUE')
  await p.waitForFunction(()=>document.body.textContent.includes('未保存')||document.body.textContent.includes('草稿已保存'))
  const unsaved=await area.inputValue()
  const normalized=await menuCopy('复制 Markdown 内容','已复制 Markdown 内容')
  assert.ok(normalized.includes('UNSAVED_EXPORT_VALUE'));assert.ok(!normalized.includes('- `lmd:toggle` Fold title'));assert.equal(await area.inputValue(),unsaved)
  steps.push('current dirty editor snapshot exported without write')
  // Another read-only root stays read-only and offers the same conversion.
  await p.locator('button.file-row').filter({hasText:'Only.md'}).first().click()
  await frame.getByRole('button',{name:'复制正文',exact:true}).waitFor()
  if(await toast.isVisible())await toast.getByRole('button',{name:'关闭提示'}).click().catch(()=>{})
  await frame.getByRole('button',{name:'复制正文',exact:true}).click();await toast.filter({hasText:'已复制 Markdown 内容'}).waitFor()
  assert.equal(await paste(),fold.replace('`lmd:toggle` ','')+'\n')
  assert.equal(await readFile(readonlyDisk,'utf8'),fold+'\n')
  steps.push('readonly copy button exports without modification')
  assert.equal(await readFile(disk,'utf8'),source)
  assert.equal((await stat(disk)).mtimeMs,before)
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[])
  console.log('PASS portable clipboard '+browser.version()+': '+steps.join('; '))
}catch(error){console.error('Completed assertion groups:',steps);throw error}finally{
  await browser?.close();await api?.close()
  if(receiver)await new Promise(ok=>receiver.close(ok))
  await rm(dir,{recursive:true,force:true,maxRetries:3})
  if(servicePort){
    const witness=http();await new Promise((ok,no)=>witness.once('error',no).listen(servicePort,'127.0.0.1',ok))
    await new Promise(ok=>witness.close(ok));cleanup=true
  }else cleanup=true
  console.log('cleanup: '+(cleanup?'browser closed, temporary service port released':'not confirmed'))
}
