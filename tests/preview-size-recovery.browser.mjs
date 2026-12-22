// Browser + live NTFS/posix monitor: a preview is not a complete editing baseline, and ordinary recovery never takes over another tab.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {access,mkdir,mkdtemp,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const tmp=await mkdtemp(path.join(tmpdir(),'lmd-preview-size-recovery-'))
const notes=path.join(tmp,'notes'),limit=1048576,checks=[],calls=[],errors=[],contexts=[],gates=[]
const names=['1-超限到完整.md','2-另一个标签占有.md','3-迟到的普通租约.md']
const encode=text=>Buffer.from('\uFEFF'+text.replaceAll('\n','\r\n'))
const first='# 同页恢复完整正文\n\n真实文件末尾🙂。\n',second='# 真实其他编辑者\n\n保留源文件编码。\n',third='# 并发变化中的正文\n\n完整结尾。\n'
const oversized=(head,tail)=>{const prefix=encode('# '+head+'\n\n');return Buffer.concat([prefix,Buffer.alloc(limit-prefix.length,0x78),Buffer.from('\r\n'+tail+'\r\n')])}
const bigA=oversized('超限原件','不在节选内1'),bigB=oversized('超限原件','不在节选内2')
const pth=r=>new URL(r.url()).pathname
const area=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
const raw=p=>p.locator('.editing > .raw')
const toolbar=p=>p.locator('.document-bar .save-state')
const target=id=>'/api/docs/'+id
const hostSave=async p=>{await p.locator('.breadcrumb .path-copy-button').focus();await p.keyboard.press('Control+s')}
let service,browser,port
const reserve=async(p=0)=>{
  const socket=net.createServer();socket.listen(p,'127.0.0.1');await once(socket,'listening')
  const n=socket.address().port;await new Promise((ok,no)=>socket.close(e=>e?no(e):ok()));return n
}
async function heat(){
  if (!process.env.LOCALMD_TEST_HEAT_STOP) return
  await access(process.env.LOCALMD_TEST_HEAT_STOP).then(()=>assert.fail('thermal protection stopped test'),e=>assert.equal(e.code,'ENOENT'))
}
const testWait=async check=>{for(const end=Date.now()+8000;Date.now()<end;){await heat();if(await check())return;await new Promise(r=>setTimeout(r,85))}assert.fail('Timed out waiting for browser state')}
const waitRes=(p,id,action,status,suffix='/lease',method='POST')=>{
  const w=p.waitForResponse(r=>pth(r)===target(id)+suffix&&r.request().method()===method&&r.status()===status&&(!action||r.request().postDataJSON()?.action===action))
  w.catch(()=>{});return w
}
const observe=(p,id,access,text)=>{
  const w=p.waitForResponse(async r=>{
    if(pth(r)!==target(id)||r.request().method()!=='GET'||r.status()!==200)return false
    try{const data=await r.json();return data.access===access&&data.text.startsWith(text)}catch{return false}
  })
  w.catch(()=>{});return w
}
const takeOver=p=>p.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true})
const leaseCalls=(p,id,after)=>calls.slice(after).filter(x=>x.tab===p&&x.path===target(id)+'/lease')
const docWrites=(id,after=0)=>calls.slice(after).filter(x=>x.path.startsWith(target(id))&&!x.path.endsWith('/lease'))
function bodyLog(r,tab){
  if(['GET','HEAD','OPTIONS'].includes(r.method())||!pth(r).startsWith('/api/docs/'))return
  const d=r.postDataJSON()
  calls.push({tab,method:r.method(),path:pth(r),action:d?.action,textHash:typeof d?.text==='string'?createHash('sha256').update(d.text).digest('hex'):undefined})
}
async function gate(page,id,realResponse) {
  let arrived,unlock,active=true
  const entered=new Promise(resolve=>arrived=resolve),paused=new Promise(resolve=>unlock=resolve)
  const unhold=()=>{if(active){active=false;unlock()}}
  gates.push(unhold)
  const endpoint='**'+target(id)+'/lease'
  const handler=async route=>{
    if(!active||route.request().postDataJSON()?.action!=='acquire')return route.continue()
    const real=realResponse?await route.fetch():undefined
    arrived(real);await paused
    if(real)await route.fulfill({response:real});else await route.continue()
  }
  await page.route(endpoint,handler)
  return {
    entered:()=>Promise.race([entered,new Promise((_,no)=>setTimeout(()=>no(Error('natural acquire did not reach gate')),6500).unref())]),
    unhold,dispose:()=>page.unroute(endpoint,handler),
  }
}
const disk=async (filename,b)=>assert.deepEqual(await readFile(filename),b)
const snapshot=async f=>({sha:createHash('sha256').update(await readFile(f)).digest('hex'),mtime:String((await stat(f,{bigint:true})).mtimeNs)})
try {
  await mkdir(notes)
  const files=names.map(n=>path.join(notes,n))
  for(const f of files)await writeFile(f,bigA)
  const guard=path.join(notes,'旁路.md');await writeFile(guard,encode('# 无关哨兵\n'))
  const guarded=await snapshot(guard)
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:notes,access:'edit'}];cfg.ui.maxFileMiB=1;cfg.ui.mode='sv';cfg.logging.enabled=false;cfg.plantuml.enabled=false
  Object.assign(cfg.save,{mode:'auto',idleMs:2800,draftDelayMs:1500,draftMaxWaitMs:2100})
  Object.assign(cfg.scan,{settleMs:130,openCheckSeconds:1})
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan.sharesFile=path.join(tmp,'unused-shares.yaml')
  cfg.server.port=port=await reserve();assert.notEqual(port,17680)
  service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
  await heat()
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
  async function begin(label){
    const ctx=await browser.newContext({viewport:{width:1280,height:800},colorScheme:'dark',locale:'zh-CN'})
    contexts.push(ctx)
    await ctx.addInitScript(()=>{if(self===top) try{localStorage.setItem('localmd.ui.startup','"blank"')}catch{}})
    await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{errors.push('external request');return r.abort()})
    const p=await ctx.newPage();p.setDefaultTimeout(8300)
    p.on('request',r=>bodyLog(r,label));p.on('pageerror',e=>errors.push(e.message))
    const catalog=p.waitForResponse(r=>pth(r)==='/api/catalog'&&r.ok())
    await p.goto(service.ticket());const ids=(await (await catalog).json()).docs
    const tree=p.locator('aside.sidebar > .tree-body'),folder=tree.locator('[data-menu-folder=notes]')
    await folder.waitFor()
    if(await folder.getAttribute('aria-expanded')!=='true')await folder.click()
    return {p,ids:names.map(n=>ids.find(d=>d.path===n).docId),async open(i){
      await folder.waitFor()
      if(await folder.getAttribute('aria-expanded')!=='true')await folder.click()
      await tree.locator('[data-menu-doc="'+ids.find(d=>d.path===names[i]).docId+'"]').click()
      await p.waitForFunction(value=>new URL(location.href).searchParams.get('doc')===value,ids.find(d=>d.path===names[i]).docId)
    }}
  }
  const A=await begin('A'),[one,two,three]=A.ids
  const start=calls.length
  await A.open(0);await raw(A.p).waitFor();await hostSave(A.p)
  assert.equal(await toolbar(A.p).innerText(),'只读')
  assert.equal(leaseCalls('A',one,start).length,0)
  assert.equal(docWrites(one).length,0)
  let granted=waitRes(A.p,one,'acquire',200)
  let changed=observe(A.p,one,'edit',first)
  await writeFile(files[0],encode(first))
  assert.equal((await (await changed).json()).truncated,undefined);await granted
  await testWait(async()=>await area(A.p).count()===1&&await area(A.p).isEditable()&&await area(A.p).inputValue()===first)
  assert.equal(await takeOver(A.p).count(),0)
  assert.deepEqual(leaseCalls('A',one,start).filter(x=>x.action!=='renew').map(x=>x.action),['acquire'])
  const beforeDirty=calls.length
  await area(A.p).click({position:{x:40,y:15}});await A.p.keyboard.press('Control+Home');await A.p.keyboard.insertText('草稿：')
  const local='草稿：'+first
  await testWait(async()=>await area(A.p).inputValue()===local)
  changed=observe(A.p,one,'read','# 超限原件')
  const savedDraft=A.p.waitForResponse(r=>r.request().method()==='PUT'&&pth(r).startsWith(target(one)+'/drafts/')&&r.ok())
  savedDraft.catch(()=>{})
  await writeFile(files[0],bigB)
  const atGrow=Date.now(),newDisk=await snapshot(files[0])
  assert.equal((await (await changed).json()).truncated,true)
  assert.equal((await (await savedDraft).json()).saved,true)
  await testWait(async()=>await raw(A.p).count()===1&&await A.p.locator('.owner-access-bar').textContent().then(s=>s.includes('尚未写入原文件')))
  assert.equal(await raw(A.p).textContent(),local)
  assert.equal(await A.p.getByRole('button',{name:'接管编辑',exact:true}).count(),0)
  await hostSave(A.p)
  await A.p.getByRole('heading',{name:'处理外部修改'}).waitFor()
  assert.equal(await A.p.getByRole('button',{name:'保留我的版本',exact:true}).isDisabled(),true)
  await A.p.keyboard.press('Escape')
  await new Promise(r=>setTimeout(r,Math.max(0,atGrow+3000-Date.now())))
  assert.deepEqual(await snapshot(files[0]),newDisk)
  const afterReload=observe(A.p,one,'read','# 超限原件')
  await A.p.reload({waitUntil:'domcontentloaded'})
  const restored=await (await afterReload).json()
  assert.equal(restored.truncated,true)
  assert.deepEqual(restored.drafts.map(d=>[d.text,d.baseText]),[[local,first]])
  assert.deepEqual(docWrites(one,beforeDirty).map(x=>x.path.includes('/drafts/')?'draft':x.path),['draft'])
  checks.push('initial bounded preview, clean live recovery, dirty external growth: one draft, no original overwrite or false takeover prompt')

  // Delay the POST only, so a distinct real browser session can acquire first.
  await heat();await A.open(1);await raw(A.p).waitFor()
  const gateA=await gate(A.p,two,false),competition=calls.length
  changed=observe(A.p,two,'edit',second);await writeFile(files[1],encode(second));await changed;await gateA.entered()
  const B=await begin('B'),owner=waitRes(B.p,two,'acquire',200)
  await B.open(1);await owner;await testWait(()=>area(B.p).isEditable())
  const busy=waitRes(A.p,two,'acquire',423)
  gateA.unhold();assert.equal((await (await busy).json()).code,'LEASE_BUSY');await gateA.dispose()
  await takeOver(A.p).waitFor()
  assert.equal(await area(A.p).isEditable(),false);assert.equal(await area(B.p).isEditable(),true)
  assert.deepEqual(leaseCalls('A',two,competition).map(x=>x.action),['acquire'])
  await disk(files[1],encode(second))
  checks.push('real competing browser holds lease; automatic attempt gets 423, no repeat or takeover')

  // Let the server actually create A's lease; hold its *real* successful reply.
  // The watcher detects a second growth before A receives it.
  await heat();await A.open(2);await raw(A.p).waitFor()
  const gateB=await gate(A.p,three,true)
  changed=observe(A.p,three,'edit',third);await writeFile(files[2],encode(third));await changed
  const old=(await gateB.entered());assert.equal(old.status(),200)
  const staleLease=await old.json()
  changed=observe(A.p,three,'read','# 超限原件');await writeFile(files[2],bigB);await changed
  await raw(A.p).waitFor()
  assert.equal(await area(A.p).count(),0)
  const lateReturn=waitRes(A.p,three,'release',200)
  gateB.unhold()
  const released=await lateReturn
  assert.equal(released.request().postDataJSON().token,staleLease.token)
  await gateB.dispose()
  await testWait(async()=>await toolbar(A.p).innerText()==='只读')
  assert.equal(await A.p.getByRole('button',{name:'接管编辑',exact:true}).count(),0)
  await disk(files[2],bigB)
  checks.push('true late granted token released after new oversized read, never installed in editor')

  // A recovers again. B explicitly takes over A's granted but delayed token.
  // On return A may release only the old token, which must not affect B.
  await heat()
  const gateC=await gate(A.p,three,true),started=calls.length
  changed=observe(A.p,three,'edit',third);await writeFile(files[2],encode(third));await changed
  const prev=await (await gateC.entered()).json()
  const refusedB=waitRes(B.p,three,'acquire',423)
  await B.open(2);await refusedB
  await takeOver(B.p).click()
  const allowedB=waitRes(B.p,three,'takeover',200)
  await B.p.getByRole('button',{name:'确认接管',exact:true}).click()
  const winner=await (await allowedB).json()
  assert.ok(winner.epoch>prev.epoch)
  await testWait(()=>area(B.p).isEditable())
  // B's live SSE notification invalidates A's speculative grant, even though
  // the original request was successful and the file is now small.
  await new Promise(r=>setTimeout(r,150))
  const deniedRelease=waitRes(A.p,three,'release',423)
  gateC.unhold()
  const attemptedCleanup=await deniedRelease
  assert.equal(attemptedCleanup.request().postDataJSON().token,prev.token)
  await gateC.dispose()
  await takeOver(A.p).waitFor()
  assert.equal(await area(A.p).isEditable(),false)
  const edited='B：'+third
  await area(B.p).click({position:{x:42,y:15}})
  await B.p.keyboard.press('Control+Home');await B.p.keyboard.insertText('B：')
  const realCommit=waitRes(B.p,three,null,200,'/content','PUT')
  await B.p.keyboard.press('Control+s')
  await realCommit;await disk(files[2],encode(edited));assert.equal(await area(B.p).isEditable(),true)
  assert.deepEqual(leaseCalls('A',three,started).filter(x=>x.action!=='renew').map(x=>x.action),['acquire','release'])
  assert.deepEqual(calls.filter(x=>x.path.endsWith('/content')).map(x=>[x.tab,x.path]),[['B',target(three)+'/content']])
  assert.deepEqual(await snapshot(guard),guarded);await disk(files[0],bigB);await disk(files[1],encode(second))
  assert.deepEqual(errors,[])
  checks.push('true late preempted grant cannot erase newer token; original winner can commit BOM/CRLF candidate bytes')
  // A real in-flight GET crosses the browser lifecycle handler; dispatching the
  // lifecycle event here is deliberate timing control, not a native BFCache claim.
  await heat()
  await A.open(0);await raw(A.p).waitFor()
  const heldEndpoint='**'+target(one)
  let releaseRead,notifyRead,heldOnce=false
  const overHide=new Promise(r=>releaseRead=r),accepted=new Promise(r=>notifyRead=r)
  gates.push(releaseRead)
  const holdSnapshot=async route=>{
    if(heldOnce||route.request().method()!=='GET')return route.continue()
    const reply=await route.fetch()
    if(reply.status()!==200||(await reply.json()).access!=='edit')return route.fulfill({response:reply})
    heldOnce=true;notifyRead();await overHide
    return route.fulfill({response:reply})
  }
  await A.p.route(heldEndpoint,holdSnapshot)
  const clearAfterPark='# 离页期间缩小\n\n没有在隐藏期获得编辑权。\n'
  const parkedRead=observe(A.p,one,'edit',clearAfterPark),parked=calls.length
  await writeFile(files[0],encode(clearAfterPark))
  await Promise.race([accepted,new Promise((_,no)=>setTimeout(()=>no(Error('real read did not reach lifecycle gate')),6300).unref())])
  await A.p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})))
  releaseRead();await parkedRead
  await testWait(async()=>await area(A.p).count()===1&&await area(A.p).inputValue()===clearAfterPark)
  assert.equal(await area(A.p).isEditable(),false)
  assert.equal(leaseCalls('A',one,parked).filter(x=>x.action==='acquire').length,0)
  await A.p.unroute(heldEndpoint,holdSnapshot)
  const restoredLease=waitRes(A.p,one,'acquire',200)
  await A.p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
  await restoredLease
  await testWait(()=>area(A.p).isEditable())
  assert.deepEqual(leaseCalls('A',one,parked).filter(x=>x.action!=='renew').map(x=>x.action),['acquire'])
  assert.equal(docWrites(one,parked).length,0)
  await disk(files[0],encode(clearAfterPark));await disk(files[1],encode(second))
  assert.deepEqual(errors,[])
  checks.push('real delayed size GET across controlled pagehide/pageshow: no lease while suspended, exactly one ordinary acquire on resume, no save')
  console.log(JSON.stringify({checks,records:calls.length,screens:'two independent Chrome contexts',bytePreservation:true}))
} finally {
  for(const unhold of gates)unhold()
  try { for(const c of contexts)await c.close() }
  finally {try{await browser?.close()}finally{await service?.close()}}
  if(port)assert.equal(await reserve(port),port)
  const resolved=await realpath(tmp),base=await realpath(tmpdir())
  assert.equal(path.dirname(resolved).toLowerCase(),base.toLowerCase())
  assert.ok(path.basename(resolved).startsWith('lmd-preview-size-recovery-'))
  await rm(resolved,{recursive:true,force:true,maxRetries:4,retryDelay:300})
  await access(resolved).then(()=>assert.fail('isolated fixture remains'),e=>assert.equal(e.code,'ENOENT'))
}
