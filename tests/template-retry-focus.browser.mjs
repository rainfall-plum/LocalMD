// Run after npm run build from the repository root. Only synthetic documents and loopback.
import assert from 'node:assert/strict'
import path from 'node:path'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-template-retry-'))
const notes=path.join(tmp,'notes'), fixture='Synthetic template retry baseline\n'
const title='template-retry-result', templateName='01-通用笔记.md'
const listen=(listener,port)=>new Promise((resolve,reject)=>listener.once('error',reject).listen(port,'127.0.0.1',resolve))
const close=listener=>new Promise((resolve,reject)=>listener.close(error=>error?reject(error):resolve()))
const rejectRetry=(n)=>({status:503,json:{message:'测试用暂时报错 '+n}})
const stages=new Map(), responses=[], posts=[], pageErrors=[]
let server,browser,context,gets=0
try{
  await mkdir(notes)
  await writeFile(path.join(notes,'initial.md'),fixture)
  const cfg=loadConfig('localmd.example.yaml')
  const probe=net.createServer()
  await listen(probe,0);cfg.server.port=probe.address().port;await close(probe)
  assert.notEqual(cfg.server.port,17680)
  cfg.roots=[{id:'fixture',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan={host:'192.0.2.1',port:17682,sharesFile:path.join(tmp,'shares.yaml')}
  await writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
  cfg.plantuml.enabled=false
  cfg.logging.enabled=false
  server=await createServer(cfg)
  await server.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  context=await browser.newContext({viewport:{width:1440,height:900}})
  const page=await context.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror',err=>pageErrors.push(err.message))
  const base='http://127.0.0.1:'+cfg.server.port
  const templates='/api/library/templates', files='/api/library/files'
  page.on('response',r=>{if(r.url()===base+templates)responses.push(r.status())})
  page.on('request',r=>{if(r.url()===base+files&&r.method()==='POST')posts.push(r.postDataJSON())})
  await page.route(base+templates, async route=>{
    const phase=++gets
    if([2,3,4,6].includes(phase)) await new Promise(resolve=>stages.set(phase,resolve))
    if([1,2,3,5,6].includes(phase))await route.fulfill(rejectRetry(phase))
    else await route.continue()
  })
  await page.goto(server.ticket())
  const settings=page.getByRole('dialog',{name:'设置',exact:true})
  const directory=settings.getByRole('tab',{name:'文档目录',exact:true})
  const create=settings.getByRole('button',{name:'新建文档',exact:true})
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const dialog=page.getByRole('dialog',{name:'新建文档',exact:true})
  const input=dialog.getByRole('textbox'), retry=button('重试',dialog), cancel=button('取消',dialog)
  const picker=dialog.getByRole('combobox',{name:'文档模板',exact:true})
  const active=locator=>locator.evaluate(e=>e===document.activeElement)
  async function tabTo(locator){
    for(let i=0;i<8;i++){if(await active(locator))return;await page.keyboard.press('Tab')}
    assert.ok(await active(locator),'target reached by Tab without script focus')
  }
  async function openCreate(alreadyInDirectory=false){
    if(!alreadyInDirectory){await page.locator('footer.side-bottom').getByRole('button',{name:'设置',exact:true}).click();await directory.click()}
    assert.equal(await directory.getAttribute('aria-selected'),'true');await create.click()
    await page.waitForFunction(()=>document.activeElement?.matches('dialog[open] input'))
  }
  async function pending(n){
    await page.keyboard.press('Enter')
    await retry.waitFor({state:'hidden'})
    for(let i=0;!stages.has(n)&&i<100;i++)await page.waitForTimeout(20)
    assert.ok(stages.has(n),'GET '+n+' actually pending')
    assert.ok(await active(picker),'focus stays on the template picker while retry is pending')
  }
  const error=n=>dialog.getByRole('alert').getByText('模板未能载入：测试用暂时报错 '+n,{exact:true})
  await openCreate();await error(1).waitFor()
  assert.ok(await active(input),'initial template error does not steal path focus')
  await page.keyboard.type(title);await tabTo(retry)
  await pending(2);stages.get(2)();await error(2).waitFor()
  assert.ok(await active(retry),'an untouched focus returns to the newly available retry')
  await pending(3);await page.keyboard.press('Tab')
  assert.ok(await active(cancel));stages.get(3)();await error(3).waitFor()
  assert.ok(await active(cancel),'retry failure does not steal deliberately moved focus')
  await tabTo(retry);await pending(4)
  const success=page.waitForResponse(r=>r.url()===base+templates&&r.status()===200)
  stages.get(4)();await success
  assert.ok(await active(picker),'successful retry keeps focus on the now-populated picker')
  assert.equal(await input.inputValue(),title)
  assert.equal(posts.length,0,'loading templates does not submit the form')
  await page.keyboard.press('Enter')
  await page.getByRole('option',{name:'01-通用笔记',exact:true}).waitFor()
  await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter')
  assert.equal(await picker.getAttribute('title'),'01-通用笔记')
  await tabTo(button('新建文档',dialog));await page.keyboard.press('Enter')
  await dialog.waitFor({state:'hidden'});await page.locator('.breadcrumb [aria-current=page]').filter({hasText:title+'.md'}).waitFor()
  assert.equal(await page.getByRole('dialog').count(),0,'successful creation returns to the opened document')
  assert.equal(posts.length,1);assert.equal(posts[0].template,templateName)
  assert.deepEqual(await readFile(path.join(notes,title+'.md')),await readFile(path.join('templates','zh-CN',templateName)))
  assert.equal(await readFile(path.join(notes,'initial.md'),'utf8'),fixture)

  await openCreate();await error(5).waitFor();await tabTo(retry);await pending(6)
  const aborted=page.waitForEvent('requestfailed',{predicate:r=>r.url()===base+templates})
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'});await settings.waitFor();await create.and(page.locator(':focus')).waitFor()
  assert.equal(await directory.getAttribute('aria-selected'),'true')
  assert.match((await aborted).failure()?.errorText??'',/ABORT/i)
  stages.get(6)()
  await openCreate(true)
  await page.keyboard.press('Tab');await tabTo(picker)
  await page.keyboard.press('Enter')
  await page.getByRole('option',{name:'01-通用笔记',exact:true}).waitFor()
  assert.equal(await input.inputValue(),'')
  assert.equal(await dialog.getByRole('alert').count(),0)
  await page.keyboard.press('Escape');await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'});await settings.waitFor();await create.and(page.locator(':focus')).waitFor()
  assert.equal(await directory.getAttribute('aria-selected'),'true')
  assert.deepEqual(pageErrors,[])
  assert.equal(gets,7)
  assert.deepEqual(responses,[503,503,503,200,503,200])
  console.log('PASS template retry: keyboard focus, failure/renewal/success, abort and reopen, created bytes; 7 GET / 1 POST')
}finally{
  for(const release of stages.values())release()
  try{await context?.close()}finally{
    try{await browser?.close()}finally{
      try{await server?.close()}finally{
        if(path.dirname(tmp)===tmpdir()&&path.basename(tmp).startsWith('LocalMD-template-retry-'))await rm(tmp,{recursive:true,force:true,maxRetries:3})
      }
    }
  }
}
