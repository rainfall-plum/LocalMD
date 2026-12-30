// Real failed file transactions keep the initiating keyboard position, without allowing re-entry.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {access,mkdir,mkdtemp,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const tmp=await mkdtemp(path.join(tmpdir(),'lmd-file-mutation-focus-'))
const notes=path.join(tmp,'notes'), archive=path.join(notes,'归档')
const names={source:'合成原稿.md',protected:'另一标签正在编辑.md',neighbor:'邻居.md'}
const bytes=Buffer.from('\uFEFF# 事务副本哨兵\r\n\r\n保留这些字节。\r\n')
const endpoint='/api/library/files',contextBox='.workspace-context',states=[]
let service,browser,port,release
const contexts=[]
const reserve=async(p=0)=>{
  const socket=net.createServer()
  socket.listen(p,'127.0.0.1');await once(socket,'listening')
  const n=socket.address().port
  await new Promise((resolve,reject)=>socket.close(e=>e?reject(e):resolve()))
  return n
}
try {
  await mkdir(archive,{recursive:true})
  const paths={source:path.join(notes,names.source),protected:path.join(notes,names.protected),neighbor:path.join(archive,names.neighbor)}
  await writeFile(paths.source,bytes)
  await writeFile(paths.protected,'# 另一个页面持锁哨兵\n')
  await writeFile(paths.neighbor,'# 旁路不应变动\n')
  const files=Object.values(paths)
  const snap=()=>Promise.all(files.map(async p=>({bytes:await readFile(p),mtimeNs:(await stat(p,{bigint:true})).mtimeNs})))
  const initial=await snap()
  const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await readFile('localmd.example.yaml','utf8'))
  cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  cfg.save.mode='manual';cfg.logging.enabled=false;cfg.plantuml.enabled=false
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan.sharesFile=path.join(tmp,'unused-shares.yaml');cfg.server.port=port=await reserve()
  assert.notEqual(port,17680)
  service=await createServer(cfg)
  await service.app.listen({port,host:'127.0.0.1'})
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
  async function open() {
    const ctx=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'dark',locale:'zh-CN'})
    contexts.push(ctx)
    await ctx.addInitScript(()=>{
      if (window === window.top) try { localStorage.setItem('localmd.ui.startup','"blank"') } catch { /* private storage may be unavailable */ }
    })
    const page=await ctx.newPage();page.setDefaultTimeout(6500)
    await page.goto(service.ticket())
    const tree=page.locator('aside.sidebar > .tree-body')
    const folder=tree.locator('[data-menu-folder=notes]')
    await folder.waitFor()
    if(await folder.getAttribute('aria-expanded')!=='true')await folder.click()
    return {page,tree,folder}
  }
  const main=await open(), page=main.page
  const sent=[],errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{
    const u=new URL(r.url())
    if(r.method()!=='GET'&&u.pathname!=='/api/session'&&!u.pathname.endsWith('/lease')){
      sent.push({method:r.method(),route:u.pathname,action:r.postDataJSON()?.action,target:r.postDataJSON()?.target})
    }
  })
  const doc=name=>main.tree.getByRole('button',{name,exact:true})
  const getDialog=()=>page.getByRole('dialog')
  const input=()=>getDialog().getByRole('textbox',{name:/^(?:目标相对路径|文件名)$/})
  const button=name=>getDialog().getByRole('button',{name,exact:true})
  const focused=l=>l.evaluate(el=>el===document.activeElement)
  const row=(word)=>getDialog().getByRole('alert').filter({hasText:word})
  const expected=(url,method,status)=>{
    const res=page.waitForResponse(r=>r.request().method()===method&&new URL(r.url()).pathname===url&&(status===undefined||r.status()===status))
    res.catch(()=>{});return res
  }
  async function choose(owner,label) {
    await owner.click({button:'right'})
    await page.locator(contextBox).getByRole('menuitem',{name:label,exact:true}).click()
    await getDialog().getByRole('heading',{name:label,exact:true}).waitFor()
  }
  async function begin(action,activate) {
    // Returning the wrapper avoids resolving the request before the trusted input fires.
    const gate=await prepareGate()
    const count=sent.length
    await activate()
    const payload=await Promise.race([gate.waiting,new Promise((_,reject)=>setTimeout(()=>reject(Error('route not reached')),2200).unref())])
    assert.equal(payload.action,action)
    return count
  }
  async function prepareGate() {
    let arrived
    const waiting=new Promise(r=>arrived=r), held=new Promise(r=>release=r)
    await page.route('**'+endpoint,async route=>{arrived(route.request().postDataJSON());await held;await route.continue()},{times:1})
    return {waiting}
  }
  const unblock=()=>{release();release=null}
  async function fillPath(text) {await page.keyboard.press('Control+a');await page.keyboard.insertText(text);assert.equal(await input().inputValue(),text)}
  async function dialogClosed() {await getDialog().waitFor({state:'hidden'})}
  async function rejectPathAction(action,label,bad,expectedFailure={status:404,code:'NOT_FOUND',message:'文件已移动或不存在'}) {
    await choose(doc(names.source),label)
    assert.ok(await focused(input()))
    await fillPath(bad)
    const refused=expected(endpoint,'POST',expectedFailure.status)
    const before=await begin(action,()=>page.keyboard.press('Enter'))
    await button('正在处理…').waitFor()
    assert.ok(await focused(input()))
    assert.equal(await input().evaluate(el=>el.readOnly),true)
    assert.equal(await button('正在处理…').getAttribute('aria-busy'),'true')
    await page.keyboard.insertText('这段不应写入在途路径')
    assert.equal(await input().inputValue(),bad)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    assert.ok(await getDialog().isVisible())
    assert.equal(sent.length,before+1,'a real waiting Enter cannot queue a second file operation')
    unblock()
    assert.equal((await (await refused).json()).code,expectedFailure.code)
    await row(expectedFailure.message).waitFor()
    assert.ok(await focused(input()),'failure must leave the path immediately editable by keyboard')
    assert.equal(await input().evaluate(el=>el.readOnly),false)
    assert.equal(await input().inputValue(),bad)
    assert.deepEqual(await snap(),initial)
    states.push(action+': '+expectedFailure.status+' retains focused path')
  }
  await rejectPathAction('copy','复制文档','未建立目录/副本')
  await fillPath('归档/副本')
  const copyResponse=expected(endpoint,'POST',200)
  await page.keyboard.press('Enter');const copied=(await (await copyResponse).json()).file
  assert.ok(copied.docId)
  await dialogClosed()
  await page.frameLocator('iframe').getByRole('heading',{name:'事务副本哨兵',exact:true,level:1}).waitFor()
  assert.ok((await readFile(path.join(archive,'副本.md'))).equals(bytes))
  assert.equal(new URL(page.url()).searchParams.get('doc'),copied.docId)
  // Rename no longer exposes directory paths; malformed leafs are rejected
  // locally, and the existing conflict path still retains the initiating field.
  await choose(doc(names.source),'重命名')
  assert.equal(await input().inputValue(),names.source)
  const count=sent.length
  for(const invalid of ['未建立目录/新名称','未建立目录\\新名称','.','..']){
    await fillPath(invalid)
    await row('请输入单个有效的名称').waitFor()
    assert.equal(await input().getAttribute('aria-invalid'),'true')
    assert.ok(await button('重命名').isDisabled())
    await page.keyboard.press('Enter')
    assert.equal(sent.length,count)
    assert.ok(await focused(input()))
  }
  await fillPath(names.source)
  assert.ok(await button('重命名').isDisabled())
  await page.keyboard.press('Escape');await dialogClosed()
  states.push('rename: path separators, dot names and unchanged name do not submit')
  await rejectPathAction('rename','重命名',names.protected,{status:409,code:'EXISTS',message:'目标已存在'})
  await page.keyboard.press('Escape');await dialogClosed()
  await rejectPathAction('move','移动文档','未建立目录/移动后')
  await page.keyboard.press('Escape');await dialogClosed()
  // A mouse submission must keep its control, and a real manual focus move is not undone on failure.
  await choose(main.folder,'新建文档')
  await fillPath(names.source)
  const existed=expected(endpoint,'POST',409)
  const creation=await begin('create',()=>button('新建文档').click())
  await button('正在处理…').waitFor()
  assert.equal(await button('正在处理…').getAttribute('aria-disabled'),'true')
  assert.ok(await focused(button('正在处理…')))
  const busy=await button('正在处理…').boundingBox()
  assert.ok(busy)
  await page.mouse.click(busy.x+busy.width/2,busy.y+busy.height/2)
  assert.equal(sent.length,creation+1,'pointer activation while waiting is blocked')
  await input().click()
  assert.ok(await focused(input()))
  unblock()
  assert.equal((await (await existed).json()).code,'EXISTS')
  await row('目标已存在').waitFor()
  assert.ok(await focused(input()),'failure must not steal a real manual focus move')
  await page.keyboard.press('Escape');await dialogClosed()
  states.push('create: 409 retains deliberate focus change and Esc still closes')

  // Actual second session holds the source. Trash is rejected by the real server, not mocked.
  const other=await open()
  const lease=other.page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith('/lease')&&r.ok())
  lease.catch(()=>{})
  await other.tree.getByRole('button',{name:names.protected,exact:true}).click()
  await lease
  await other.page.frameLocator('iframe').getByRole('heading',{name:'另一个页面持锁哨兵',exact:true,level:1}).waitFor()
  await choose(doc(names.protected),'移到回收站')
  const busyFile=expected(endpoint,'POST',409)
  const trash=await begin('trash',()=>button('移到回收站').click())
  const inFlight=button('正在移入…');await inFlight.waitFor()
  assert.ok(await focused(inFlight))
  assert.equal(await inFlight.getAttribute('aria-disabled'),'true')
  await page.keyboard.press('Enter')
  assert.equal(sent.length,trash+1)
  unblock()
  assert.equal((await (await busyFile).json()).code,'BUSY')
  await row('文档仍被占用').waitFor()
  assert.ok(await focused(button('移到回收站')))
  await page.keyboard.press('Escape');await dialogClosed()
  states.push('trash: real 409 BUSY preserves the same submit control')

  assert.deepEqual(sent.map(x=>[x.method,x.route,x.action]),['copy','copy','rename','move','create','trash'].map(a=>['POST',endpoint,a]))
  assert.deepEqual(await snap(),initial)
  await access(path.join(notes,'未建立目录')).then(()=>assert.fail('unexpected directory creation'),e=>assert.equal(e.code,'ENOENT'))
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({states,requests:sent.length,exactCopy:true,originalsUnaffected:true}))
} finally {
  release?.()
  try { for(const ctx of contexts) await ctx.close() }
  finally { try {await browser?.close()} finally {await service?.close()} }
  if(port) await reserve(port)
  const abs=await realpath(tmp),base=await realpath(tmpdir())
  assert.equal(path.dirname(abs).toLowerCase(),base.toLowerCase())
  assert.ok(path.basename(abs).startsWith('lmd-file-mutation-focus-'))
  await rm(abs,{recursive:true,force:true,maxRetries:4,retryDelay:350})
}
