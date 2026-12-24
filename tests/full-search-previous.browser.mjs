// One Windows/Chrome desktop regression. All server state and docs are temporary.
import assert from 'node:assert/strict'
import path from 'node:path'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {access,mkdir,mkdtemp,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const evidence=process.env.LOCALMD_SEARCH_PREVIOUS_EVIDENCE
const temp=await mkdtemp(path.join(tmpdir(),'lmd-search-previous-')), notes=path.join(temp,'notes')
const result={checks:[],requests:[],screenshots:[],cleanup:{}}
const old=('交接ARCHIVE0987654321').repeat(5), fresh='新的唯一匹配', missing='没有此内容的合成查询', a='目标归档说明', b='另一目录'
const pathOld=path.join(notes,a+'.md'), pathNew=path.join(notes,b,'新内容.md')
const docs=new Map([[pathOld,'# 原始文件\n\n内容：'+old+'\n'],[pathNew,'# 新文件\n\n内容：'+fresh+'\n']])
const isSearch=r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/library/search'
const gate=()=>{let open;const promise=new Promise(resolve=>open=resolve);return {promise,open}}
const release=gate(),seen=gate()
const bind=async port=>{
  const listener=net.createServer()
  await new Promise((resolve,reject)=>listener.once('error',reject).listen(port,'127.0.0.1',resolve))
  const actual=listener.address().port
  await new Promise(resolve=>listener.close(resolve))
  return actual
}
let service,ctx,port,page
try {
  await mkdir(path.join(notes,b),{recursive:true})
  if(evidence)await mkdir(evidence,{recursive:true})
  for(const [file,content] of docs)await writeFile(file,content)
  const mtimes=new Map()
  for(const file of docs.keys())mtimes.set(file,(await stat(file,{bigint:true})).mtimeNs)
  assert.ok(old.length>=80&&old.length<=100)
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')})
  cfg.lan.sharesFile=path.join(temp,'absent.yaml')
  cfg.plantuml.enabled=false
  port=await bind(0);cfg.server.port=port;result.port=port
  service=await createServer(cfg,undefined,path.join(temp,'logs'))
  await service.app.listen({port,host:'127.0.0.1'})
  ctx=await chromium.launchPersistentContext(path.join(temp,'chrome'),{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true,viewport:{width:1280,height:800},locale:'en-US',colorScheme:'dark'})
  await ctx.addInitScript(()=>{if(self===top)try{localStorage.setItem('localmd.ui.searchAsYouType','false');localStorage.setItem('localmd.ui.searchResultMode','"sv"')}catch{}})
  page=ctx.pages()[0]??await ctx.newPage()
  const session=await ctx.newCDPSession(page)
  result.browser=(await session.send('Browser.getVersion')).product
  await session.detach()
  await page.goto('chrome://settings/appearance')
  const scale=page.locator('select').filter({has:page.locator('option').filter({hasText:'150%'})}).first()
  await scale.selectOption({label:'150%'})
  assert.equal((await scale.locator('option:checked').innerText()).trim(),'150%')
  const errors=[],blocked=[],mutations=[]
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{blocked.push(new URL(r.request().url()).origin);return r.abort()})
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{const p=new URL(r.url()).pathname;if(isSearch(r))result.requests.push({q:r.postDataJSON().q,prefix:r.postDataJSON().prefix});else if(r.method()!=='GET'&&/\/(content|drafts)$/.test(p))mutations.push(p)})
  page.setDefaultTimeout(5000)
  await page.goto(service.ticket(),{waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>Math.abs(devicePixelRatio-1.5)<.015&&Math.abs(visualViewport.scale-1)<.01)
  result.viewport=await page.evaluate(()=>({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,scale:visualViewport.scale,theme:document.documentElement.dataset.theme}))
  assert.ok(Math.abs(result.viewport.w*1.5-1280)<2&&Math.abs(result.viewport.h*1.5-800)<2)
  await page.locator('.breadcrumb [aria-current=page]').first().waitFor()
  assert.equal(result.viewport.theme,'dark')

  const panel=page.getByRole('dialog',{name:'全文搜索'}), input=panel.getByRole('textbox',{name:'搜索正文'})
  const opener=page.locator('footer.side-bottom').getByRole('button',{name:'设置',exact:true})
  const list=panel.locator('.full-search-results'), hit=panel.locator('[data-hit]')
  const provenance=panel.locator('.search-result-origin')
  const focus=l=>l.evaluate(el=>el===document.activeElement)
  const firstFrame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
  const shot=async n=>{if(!evidence)return;await firstFrame();await page.screenshot({path:path.join(evidence,n),animations:'disabled'});result.screenshots.push(n)}
  const open=async()=>{await page.keyboard.press('Control+Shift+f');await panel.waitFor();assert.ok(await focus(input))}
  const submit=async term=>{await input.fill(term);await input.press('Enter')}
  const live=async(term,count)=>{
    const p=page.waitForResponse(r=>isSearch(r.request())&&r.request().postDataJSON().q===term)
    p.catch(()=>{})
    await submit(term)
    const res=await p;assert.equal(res.status(),200);assert.equal((await res.json()).hits.length,count)
  }
  const belongs=async label=>{
    if(await provenance.count()===0){await shot('00-baseline-missing-origin.png');assert.fail('Retained previous results have no own attribution: '+label)}
    assert.ok((await provenance.textContent()).includes(old))
    assert.equal(await list.getAttribute('aria-describedby'),await provenance.getAttribute('id'))
    const m=await provenance.evaluate(el=>{
      const p=el.closest('dialog').getBoundingClientRect(),r=el.getBoundingClientRect()
      return {width:r.width,height:r.height,overflow:el.scrollWidth-el.clientWidth,inside:r.left>=p.left&&r.right<=p.right&&r.top>=p.top&&r.bottom<=p.bottom,nowrap:getComputedStyle(el).whiteSpace}
    })
    assert.ok(m.inside&&m.overflow<=1,label+' '+JSON.stringify(m))
    assert.ok(await hit.locator('mark').textContent()===old)
    result.checks.push({label,geometry:m,oldActionEnabled:await hit.isEnabled()})
  }
  await opener.focus()
  await open()
  await live(old,1)
  await panel.getByRole('status').filter({hasText:'找到 1 行匹配'}).waitFor()
  assert.equal(await provenance.count(),0)
  await input.fill(fresh)
  await belongs('changed input before submit')
  assert.ok(await hit.isEnabled())
  await input.press('ArrowDown')
  assert.ok(await focus(input),'typing a new query must not activate older hits by arrow')
  await shot('01-unsubmitted-long-term.png')
  await input.fill(old)
  const scope=panel.getByRole('combobox',{name:'搜索范围'})
  await scope.click()
  const picker=panel.getByRole('listbox',{name:'搜索范围'})
  await picker.getByRole('option',{name:'notes/'+b,exact:true}).click()
  assert.equal(await input.inputValue(),old)
  await belongs('identical term with a different scope')
  await page.route('**/api/library/search',async route=>{
    const {q,prefix}=route.request().postDataJSON()
    if(q===old&&prefix==='notes/'+b){seen.open();await release.promise;return route.continue().catch(()=>{})}
    if(q==='R065_ERROR_TRIAL')return route.fulfill({status:503,json:{message:'隔离测试：搜索暂时不可用'}})
    return route.continue()
  })
  await submit(old)
  let timer
  try{await Promise.race([seen.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Held search did not start')),3000)})])}finally{clearTimeout(timer)}
  await panel.getByRole('status').filter({hasText:'正在搜索'}).waitFor()
  await belongs('new request busy')
  assert.equal(await hit.isEnabled(),false)
  assert.equal(await list.getAttribute('aria-busy'),'true')
  await shot('02-busy-with-last-results.png')
  await panel.getByRole('button',{name:'停止',exact:true}).click()
  release.open()
  await panel.getByRole('status').filter({hasText:'搜索已停止'}).waitFor()
  assert.ok(await focus(panel.getByRole('button',{name:'搜索',exact:true})))
  await belongs('new request stopped')
  assert.ok(await hit.isEnabled())
  await shot('03-stopped-with-last-results.png')
  await submit('R065_ERROR_TRIAL')
  await panel.getByRole('alert').filter({hasText:'隔离测试：搜索暂时不可用'}).waitFor()
  await belongs('new request failed')
  assert.ok(await hit.isEnabled())
  assert.ok(!(await panel.getByRole('alert').textContent()).includes(old),'old results are not an error message')
  await shot('04-error-with-actionable-last-results.png')
  await input.press('ArrowDown')
  assert.ok(await focus(input))
  let tabs=0
  while(!await focus(hit)&&tabs++<12)await page.keyboard.press('Tab')
  assert.ok(await focus(hit),'older result remains reachable by keyboard')
  await page.keyboard.press('Enter')
  await panel.waitFor({state:'hidden'})
  await page.waitForFunction(a=>document.title===a,a)
  const source=page.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
  await source.waitFor()
  await source.evaluate((el,expected)=>new Promise((resolve,reject)=>{
    let tries=0
    const check=()=>el.value.slice(el.selectionStart,el.selectionEnd)===expected?resolve(true):tries++>90?reject(Error('Did not select the previous result target')):requestAnimationFrame(check)
    check()
  }),old)
  result.checks.push({label:'real keyboard opens previous result',tabs,contentSelected:old.length})
  await open()
  await live(missing,0)
  await panel.getByRole('status').filter({hasText:'没有找到匹配内容'}).waitFor()
  assert.equal(await hit.count(),0);assert.equal(await provenance.count(),0)
  await live(fresh,1)
  await panel.getByRole('status').filter({hasText:'找到 1 行匹配'}).waitFor()
  assert.equal(await hit.locator('mark').textContent(),fresh);assert.equal(await provenance.count(),0)
  await shot('05-current-results-no-stale-tag.png')
  await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'})
  for(const [f,t] of docs){assert.equal(await readFile(f,'utf8'),t);assert.equal((await stat(f,{bigint:true})).mtimeNs,mtimes.get(f))}
  assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);assert.deepEqual(mutations,[])
  result.passed=true
}catch(e){
  result.failure=String(e?.stack??e).replace(/(http:\/\/127\.0\.0\.1:\d+\/)#[A-Za-z0-9_-]+/g,'$1#[fixture-ticket]')
  throw e
}finally{
  release.open()
  try{
    if(ctx){result.cleanup.tabsBefore=ctx.pages().length;await ctx.close();result.cleanup.browser=true}
    if(service){await service.close();result.cleanup.service=true}
    if(port){await bind(port);result.cleanup.portRebound=true}
    const dir=await realpath(temp),base=await realpath(tmpdir())
    assert.equal(path.dirname(dir).toLowerCase(),base.toLowerCase())
    assert.ok(path.basename(dir).startsWith('lmd-search-previous-'))
    await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:300})
    await access(dir).then(()=>assert.fail('Fixture remains'),e=>assert.equal(e.code,'ENOENT'))
    result.cleanup.fixtureRemoved=true
  }finally{
    if(evidence)await writeFile(path.join(evidence,'result.json'),JSON.stringify(result,null,2))
    if(result.passed)console.log('PASS real Chrome previous-search source, focus, and keyboard navigation',JSON.stringify(result))
  }
}
