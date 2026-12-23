// Real Windows/Chrome acceptance of the read-only visitor UI and published-document boundary.
// Run after npm run build: node tests/lan-acceptance.browser.mjs [evidence-directory]
// This test only creates synthetic files and listens on an ephemeral loopback port. No real LAN exposure.
import assert from 'node:assert/strict'
import { mkdtemp,mkdir,readFile,rename,rm,writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { stringify } from 'yaml'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
const built=name=>import(pathToFileURL(path.resolve('dist/server',name+'.js')).href)
const [{Storage},{loadConfig},{LanPolicy},{createVisitorRoutes}]=await Promise.all(['storage','config','lan-policy','lan-server'].map(built))
import { makeAtlas,phases,rootNames,key } from './fixtures/lan-library.mjs'
const onlyUI=process.argv.includes('--ui-only'),onlyTransitions=process.argv.includes('--transitions-only')
import { visitorTransitions,ownerRestart } from './fixtures/lan-lifecycle.mjs'
const dir=await mkdtemp(path.join(os.tmpdir(),'LocalMD-lan-acceptance-'))
const out=path.resolve(process.argv[2]||path.join('test-results','lan-'+Date.now()))
await mkdir(out,{recursive:true})
const results=[],ids=new Set(),shots=[],http={catalog:0,detail:0},issues=[]
let files,service,browser,origin
const policyFile=path.join(dir,'lan-test-only.yaml'),policy=new LanPolicy(policyFile)
const compare=(group,caseId,actual,expected)=>{
  const k=group+'/'+caseId;assert.ok(!ids.has(k),'Duplicate case ID: '+k);ids.add(k)
  const item={group,id:caseId,pass:true}; results.push(item)
  try{assert.deepEqual(actual,expected,k)}catch(e){item.pass=false;item.reason=e.message;throw e}
}
const install=async val=>{
  await writeFile(policyFile+'.new',stringify(val));await rename(policyFile+'.new',policyFile)
}
async function catalog(){http.catalog++;const r=await fetch(origin+'/api/visitor/catalog');assert.equal(r.status,200,'Expected available guest catalog');return r.json()}
const esc=s=>encodeURIComponent(s)
const detail=async id=>{http.detail++;return fetch(origin+'/api/visitor/docs/'+esc(id))}
const locationKey=d=>key(d.rootId,d.path)
async function serverCases(docs,sets){
  const all=files.catalog().docs; assert.equal(all.length,docs.length,'The owner fixture scan indexed the entire generated corpus')
  const indexed=new Map(all.map(d=>[locationKey(d),d.docId]))
  for(const d of docs){d.id=indexed.get(key(d.root,d.rel));assert.ok(d.id,'Missing fixture: '+d.rel)}
  for(const phase of sets){
    await install(phase.policy)
    const feed=await catalog()
    assert.ok(Array.isArray(feed.roots)&&Array.isArray(feed.docs),'Published catalog schema')
    const seen=new Map(feed.docs.map(d=>[locationKey(d),d]))
    const expected=docs.filter(phase.visible)
    compare('catalog-aggregate',phase.name+'/unique',seen.size,feed.docs.length)
    compare('catalog-aggregate',phase.name+'/count',feed.docs.length,expected.length)
    compare('catalog-aggregate',phase.name+'/roots',feed.roots.map(r=>r.id).sort(),[...new Set(expected.map(d=>d.root))].sort())
    for(const d of docs){
      const row=seen.get(key(d.root,d.rel)), caseId=phase.name+'/'+d.root+'/'+d.rel
      compare('catalog-membership',caseId,row?.id??null,phase.visible(d)?d.id:null)
      if(row)assert.equal(typeof row.title,'string','Visitor exposes a human-readable document title')
    }
    // Document reading is tested on the actual public API with both present and withdrawn links, not just the tree.
    // At each branch check one distinct entry per publication state, including duplicate leaf names across roots.
    for(let ri=0;ri<rootNames.length;ri++)for(let fi=0;fi<6;fi++)for(const expectedVisible of [true,false]){
      const candidates=docs.filter(d=>d.r===ri&&d.f===fi&&phase.visible(d)===expectedVisible)
      if(!candidates.length)continue
      const row=candidates[(ri+fi+sets.indexOf(phase))%candidates.length],resp=await detail(row.id)
      const caseId=phase.name+'/'+row.root+'/'+row.rel
      if(expectedVisible){
        compare('document-response',caseId,resp.status,200)
        const body=await resp.json()
        compare('document-fidelity',caseId,{id:body.id,rootId:body.rootId,path:body.path,text:body.text,truncated:body.truncated},{id:row.id,rootId:row.root,path:row.rel,text:row.text,truncated:false})
      }else{
        compare('unpublished-read',caseId,resp.status,404)
        assert.ok(!(await resp.text()).includes(row.marker),'Unpublished response contains synthetic note body: '+caseId)
      }
    }
  }
}
const capture=async (p,name)=>{const target=path.join(out,name+'.png');await p.screenshot({path:target,animations:'disabled'});shots.push(name+'.png')}
const within=(b,w,h)=>!!b&&b.x>=-1&&b.y>=-1&&b.x+b.width<=w+1&&b.y+b.height<=h+1
const editingNames=['最近修改','所见即所得','即时渲染','分屏预览','保存文档','接管编辑','版本历史','恢复草稿','复制文件路径','允许局域网访问','允许局域网查看此文档','编辑工具栏','浏览器地址']
async function uiCases(docs,empty,granted) {
  await install(granted.policy)
  const available=docs.filter(granted.visible),one=available.find(d=>d.r===0&&d.n===0),two=available.find(d=>d.r===1&&d.n===0)||available.find(d=>d.r===1)
  for(const [width,height] of [[1440,900],[1280,800],[1024,768]])for(const theme of ['light','dark']){
    const ctx=await browser.newContext({viewport:{width,height},colorScheme:theme,locale:'zh-CN',serviceWorkers:'block'})
    const run=width+'x'+height+'-'+theme, check=(id,a,b)=>compare('browser',run+'/'+id,a,b)
    const page=await ctx.newPage();page.setDefaultTimeout(7000)
    const pageErrors=[],requests=[],blocked=[],consoleErrors=[]
    await ctx.route(u=>['http:','https:'].includes(u.protocol)&&u.origin!==origin,route=>{blocked.push(route.request().url());return route.abort()})
    page.on('request',r=>{const u=new URL(r.url());if(u.origin===origin&&u.pathname.startsWith('/api/'))requests.push([r.method(),u.pathname])})
    page.on('pageerror',e=>pageErrors.push(e.message))
    page.on('console',m=>{if(m.type()==='error')consoleErrors.push(m.text())})
    try{
      await page.goto(origin+'/')
      const nav=page.getByRole('navigation',{name:'已共享文档'}), search=page.getByRole('searchbox',{name:'搜索共享文档'})
      const settings=page.getByRole('button',{name:'阅读设置',exact:true})
      await nav.waitFor();await search.waitFor()
      const lnk=d=>nav.locator('[data-doc-id="'+d.id+'"]')
      const read=page.frameLocator('iframe[title="Markdown 阅读器"]')
      const heading=d=>read.getByRole('heading',{name:d.marker,exact:true}).first()
      const readyLinks=nav.locator('a[data-doc-id]')
      await lnk(one).waitFor()
      check('visible-tree-identities',(await readyLinks.evaluateAll(els=>els.filter(e=>e.checkVisibility()).map(e=>e.dataset.docId))).sort(),available.map(d=>d.id).sort())
      check('sidebar-within-viewport',within(await nav.boundingBox(),width,height),true)
      check('search-within-viewport',within(await search.boundingBox(),width,height),true)
      const firstRoot=nav.locator('[data-directory="'+rootNames[0]+'"]')
      await firstRoot.click();check('root-click-collapses',await firstRoot.getAttribute('aria-expanded'),'false')
      check('collapsed-root-hides-children',await lnk(one).isVisible(),false)
      await search.fill(one.root+'/'+one.rel);await lnk(one).waitFor()
      check('search-expands-a-collapsed-branch-for-matches',await lnk(one).isVisible(),true)
      await search.press('Enter');await heading(one).waitFor()
      check('unique-search-enter-opens-match',new URL(page.url()).searchParams.get('doc'),one.id)
      await search.fill('');await firstRoot.waitFor()
      check('clear-search-retains-prior-fold',await firstRoot.getAttribute('aria-expanded'),'false')
      await firstRoot.click();check('second-click-expands',await firstRoot.getAttribute('aria-expanded'),'true')
      await lnk(one).click();await heading(one).waitFor()
      check('opens-selected-document',new URL(page.url()).searchParams.get('doc'),one.id)
      check('marks-selected-document',await lnk(one).getAttribute('aria-current'),'page')
      check('reader-has-table',await read.getByRole('table').first().isVisible(),true)
      check('reader-has-blockquote',await read.locator('blockquote:visible').first().isVisible(),true)
      check('rendered-tasks-readonly',await read.locator('input[type=checkbox]:visible').evaluateAll(es=>es.length===2&&es.every(e=>e.disabled||e.readOnly)),true)
      check('reader-has-code',await read.locator('pre:visible').first().isVisible(),true)
      check('reader-noneditable',await read.locator('[contenteditable=true]:visible,textarea:visible,input:not([readonly]):not(:disabled):not([type=checkbox]):visible').count(),0)
      const figure=read.getByRole('img',{name:'合成色样'}).first();await figure.waitFor()
      await figure.evaluate(img=>img.decode());check('declared-image-decoded',await figure.evaluate(img=>img.complete&&img.naturalWidth>0),true)
      await lnk(two).click();await heading(two).waitFor()
      check('document-switch-active',await lnk(two).getAttribute('aria-current'),'page')
      check('document-switch-url',new URL(page.url()).searchParams.get('doc'),two.id)
      for(const label of editingNames){
        const controls=page.getByRole('button',{name:label,exact:true}).or(page.getByRole('menuitem',{name:label,exact:true})).or(page.getByRole('menuitemcheckbox',{name:label,exact:true})).or(page.getByRole('tab',{name:label,exact:true}))
        check('without-owner-action/'+label,await controls.count(),0)
      }
      check('no-recent-section',await page.getByText('最近修改',{exact:true}).count(),0)
      await page.keyboard.press('Control+k');check('search-shortcut-focus',await search.evaluate(e=>document.activeElement===e),true)
      await search.fill('入门.md')
      await page.waitForTimeout(180)
      const matching=available.filter(d=>d.file==='入门.md')
      check('search-across-roots-shows-matches',(await readyLinks.evaluateAll(els=>els.filter(e=>e.checkVisibility()).map(e=>e.dataset.docId))).sort(),matching.map(d=>d.id).sort())
      await search.fill('不存在-THIS-PATH-IS-NOT-IN-FIXTURE')
      await page.getByText('未找到匹配的文档',{exact:false}).first().waitFor()
      check('empty-search-no-document-results',await readyLinks.count(),0)
      await search.fill('');await lnk(two).waitFor()
      await capture(page,run+'-reader')
      await settings.click()
      const dialog=page.getByRole('dialog',{name:'阅读设置',exact:true})
      const sw=dialog.getByRole('switch',{name:'全宽阅读'})
      await dialog.waitFor();check('dialog-in-viewport',within(await dialog.boundingBox(),width,height),true)
      check('dialog-does-not-overflow',await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1),true)
      for(const name of ['跟随系统','浅色','深色'])check('theme-option/'+name,await dialog.getByRole('radio',{name,exact:true}).isVisible(),true)
      const opposite=theme==='light'?'深色':'浅色',radio=dialog.getByRole('radio',{name:opposite,exact:true})
      await dialog.getByText(opposite,{exact:true}).click();check('theme-actually-selected',await radio.isChecked(),true)
      const before=await sw.isChecked();await sw.click();check('width-switch-changed',await sw.isChecked(),!before)
      check('guest-settings-omit-owner-controls',await dialog.getByText(/本机配置|局域网与服务|文档目录|编辑与保存|允许局域网访问|使用配置默认值|编辑工具栏|浏览器地址|工作区|存储与维护|回收站|新建文档|打开日志|导出诊断摘要/).count(),0)
      await capture(page,width+'x'+height+'-'+(await page.evaluate(()=>document.documentElement.dataset.theme))+'-settings')
      await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
      check('escape-restores-trigger-focus',await settings.evaluate(e=>e===document.activeElement),true)
      await page.reload();await heading(two).waitFor()
      check('reload-reopens-same-document',await lnk(two).getAttribute('aria-current'),'page')
      await settings.click();await dialog.waitFor()
      check('theme-persists-after-reload',await radio.isChecked(),true)
      check('width-persists-after-reload',await sw.isChecked(),!before)
      await dialog.getByRole('button',{name:'关闭阅读设置'}).click();await dialog.waitFor({state:'hidden'})
      check('close-button-restores-trigger-focus',await settings.evaluate(e=>e===document.activeElement),true)
      // Track actual input in the sandbox as well as the parent's top layer.
      // A parent DOM hit test alone cannot catch transient compositor click-through.
      const readerBody=read.locator('body')
      const mark=()=>{window.__qaReaderClicks=[];document.addEventListener('pointerdown',e=>{if(e.isTrusted)window.__qaReaderClicks.push([e.clientX,e.clientY])},{capture:true})}
      await readerBody.evaluate(mark)
      await settings.click()
      await page.waitForFunction(()=>!!document.querySelector('dialog:modal'))
      const db=await dialog.boundingBox()
      await page.mouse.click(db.x-24,db.y+20)
      await dialog.waitFor({state:'hidden'})
      check('backdrop-blocks-sandbox-click-through',await readerBody.evaluate(()=>window.__qaReaderClicks.length),0)
      check('backdrop-restores-trigger-focus',await settings.evaluate(e=>e===document.activeElement),true)
      await heading(two).click()
      check('reader-receives-real-pointer-after-close',await readerBody.evaluate(()=>window.__qaReaderClicks.length),1)
      await page.goBack();await heading(one).waitFor()
      check('browser-back-restores-previous-document',await lnk(one).getAttribute('aria-current'),'page')
      await page.goForward();await heading(two).waitFor()
      check('browser-forward-restores-next-document',await lnk(two).getAttribute('aria-current'),'page')
      check('page-without-hscroll',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true)
      check('no-browser-exceptions',pageErrors,[])
      check('no-external-network',blocked,[])
      check('all-visitor-network-reads',requests.every(([method,url])=>method==='GET'&&url.startsWith('/api/visitor/')),true)
      check('actually-read-synthetic-http-docs',requests.filter(([m,url])=>url.includes('/docs/')).length>=2,true)
      check('no-console-errors',consoleErrors,[])
    }catch(e){await capture(page,run+'-failure').catch(()=>{});issues.push({scope:run,error:e.message});console.error('Failed browser matrix:',run,e.message)}
    finally{await ctx.close()}
  }
  // Ctrl+K must open and focus the drawer even when the reader is composited.
  for (const theme of ['light','dark']) {
    const ctx=await browser.newContext({viewport:{width:390,height:844},locale:'zh-CN',colorScheme:theme})
    try {
      const p=await ctx.newPage();p.setDefaultTimeout(5500);await p.goto(origin+'/?doc='+esc(one.id))
      const reader=p.frameLocator('iframe[title="Markdown 阅读器"]'),head=reader.getByRole('heading',{name:one.marker,exact:true}).first()
      await head.waitFor()
      const body=reader.locator('body'),drawer=p.getByRole('dialog',{name:'文档目录'}),settings=p.getByRole('dialog',{name:'阅读设置'})
      await body.evaluate(()=>{window.__qaReaderClicks=0;document.addEventListener('pointerdown',e=>{if(e.isTrusted)window.__qaReaderClicks++},{capture:true})})
      // Exercise the short pre-paint interval without relying on CPU speed.
      // Hold only the presentation callbacks of this pending dialog; use real
      // mouse/Escape and leave enabled UI and Chrome hit testing untouched.
      const trigger=p.getByRole('button',{name:'阅读设置',exact:true}),triggerBox=await trigger.boundingBox()
      await p.evaluate(()=>{
        const raf=window.requestAnimationFrame.bind(window),caf=window.cancelAnimationFrame.bind(window)
        const held=new Map();let next=-1
        window.requestAnimationFrame=cb=>{
          if(!document.querySelector('.guest-dialog:not([open])'))return raf(cb)
          const id=next--;held.set(id,cb);return id
        }
        window.cancelAnimationFrame=id=>{if(!held.delete(id))caf(id)}
        window.__releaseGuestFrame=()=>{window.requestAnimationFrame=raf;window.cancelAnimationFrame=caf;for(const cb of held.values())raf(cb);held.clear()}
      })
      try{
        const clickOpener=()=>p.mouse.click(triggerBox.x+triggerBox.width/2,triggerBox.y+triggerBox.height/2)
        await clickOpener();await p.locator('.guest-shell[data-modal-open]').waitFor()
        compare('narrow-backdrop',theme+'/pending-interval-covered',await p.locator('.guest-main').evaluate(e=>e.inert&&!document.querySelector('dialog:modal')),true)
        await clickOpener();await p.keyboard.press('Escape')
        await p.locator('.guest-shell[data-modal-open]').waitFor({state:'hidden'})
      }finally{await p.evaluate(()=>window.__releaseGuestFrame())}
      compare('narrow-backdrop',theme+'/cancelled-pending-restores-opener',await trigger.evaluate(e=>e===document.activeElement),true)
      for(const [name,dlg] of [['drawer',drawer],['settings',settings]]) {
        if(name==='drawer'){
          await p.keyboard.press('Control+k')
          await drawer.getByRole('searchbox').and(drawer.locator(':focus')).waitFor()
        }else await p.getByRole('button',{name:'阅读设置',exact:true}).click()
        await p.waitForFunction(()=>!!document.querySelector('dialog:modal'))
        const db=await dlg.boundingBox(),x=name==='drawer'?Math.ceil(db.x+db.width+8):Math.max(1,Math.floor(db.x-3)),y=name==='drawer'?220:Math.ceil(db.y+22)
        await p.mouse.click(x,y);await dlg.waitFor({state:'hidden'})
        compare('narrow-backdrop',theme+'/'+name+'-no-click-through',await body.evaluate(()=>window.__qaReaderClicks),0)
      }
      await head.click()
      compare('narrow-backdrop',theme+'/reader-restored',await body.evaluate(()=>window.__qaReaderClicks),1)
    }finally{await ctx.close()}
  }
  // A newly withdrawn document must disappear without the visitor reloading the page.
  const liveCtx=await browser.newContext({viewport:{width:1280,height:800}})
  try {
    const p=await liveCtx.newPage();await p.goto(origin+'/?doc='+esc(one.id))
    const reader=p.frameLocator('iframe[title="Markdown 阅读器"]')
    await reader.getByRole('heading',{name:one.marker,exact:true}).first().waitFor()
    const keep=available.filter(d=>d.id!==one.id).map(d=>({root:d.root,path:d.rel}))
    await install({...empty.policy,files:keep})
    await p.getByRole('heading',{name:'文档未共享或已移除'}).waitFor({timeout:10000})
    compare('live-revocation','reader-unmounted',await p.locator('iframe[title="Markdown 阅读器"]').count(),0)
    compare('live-revocation','other-docs-readable',await p.locator('a[data-doc-id="'+two.id+'"]').count(),1)
    compare('live-revocation','shared-list-removed',await p.locator('a[data-doc-id="'+one.id+'"]').count(),0)
    await capture(p,'1280x800-active-document-withdrawn')
    await install({...empty.policy,enabled:false,files:keep})
    await p.getByRole('heading',{name:'无法访问共享服务'}).waitFor({timeout:10000})
    compare('master-off','catalog-unavailable',(await fetch(origin+'/api/visitor/catalog')).status,404)
    compare('master-off','formerly-shared-body-unavailable',(await detail(two.id)).status,404)
    compare('master-off','previous-directory-cleared',await p.locator('a[data-doc-id]').count(),0)
    compare('master-off','previous-reader-removed',await p.locator('iframe[title="Markdown 阅读器"]').count(),0)
  }finally{await liveCtx.close()}
  // No shareable content is not the same as a query with no results.
  await install(empty.policy)
  const ctx=await browser.newContext({viewport:{width:1440,height:900}})
  try{
    const page=await ctx.newPage();await page.goto(origin+'/')
    await page.getByText('暂无共享文档',{exact:false}).first().waitFor({timeout:7000})
    compare('browser','empty-catalog-no-links',await page.locator('a[data-doc-id]').count(),0)
    compare('browser','empty-catalog-no-editor',await page.locator('[contenteditable=true]').count(),0)
    await capture(page,'1440x900-empty-catalog')
  }finally{await ctx.close()}
}

// 180 distinct, real browser document-open journeys; one per root/path combination,
// divided among six PC viewport/theme environments rather than replaying one click 180 times.
async function browserCorpus(docs) {
  const all={version:1,enabled:true,folders:rootNames.map(root=>({root,path:'.'})),files:[],excludeFiles:[]}
  await install(all)
  const dates=[[1440,900,'light'],[1440,900,'dark'],[1280,800,'light'],[1280,800,'dark'],[1024,768,'light'],[1024,768,'dark']]
  for(let g=0;g<dates.length;g++) {
    const [width,height,colorScheme]=dates[g],scope=width+'x'+height+'-'+colorScheme
    const ctx=await browser.newContext({viewport:{width,height},colorScheme,locale:'zh-CN',serviceWorkers:'block'})
    const errors=[],external=[]
    await ctx.route(url=>['https:','http:'].includes(url.protocol)&&url.origin!==origin,route=>{external.push(route.request().url());return route.abort()})
    const page=await ctx.newPage();page.setDefaultTimeout(10000)
    page.on('pageerror',e=>errors.push(e.message))
    try {
      await page.goto(origin+'/')
      const nav=page.getByRole('navigation',{name:'已共享文档'}), search=nav.getByRole('searchbox',{name:'搜索共享文档'})
      await nav.locator('a[data-doc-id]').first().waitFor()
      for(const [i,d] of docs.filter(d=>d.f===g).entries()){
        const name=scope+'/'+d.root+'/'+d.rel,ck=(id,a,b)=>compare('browser-library',name+'/'+id,a,b)
        await search.fill(d.root+'/'+d.rel)
        const hit=nav.locator('a[data-doc-id="'+d.id+'"]')
        await hit.waitFor()
        ck('unique-search-result',await nav.locator('a[data-doc-id]').evaluateAll(es=>es.map(e=>e.dataset.docId)),[d.id])
        if(i%2){await hit.focus();await page.keyboard.press('Enter')}else await hit.click()
        const reader=page.frameLocator('iframe[title="Markdown 阅读器"]'),view=reader.locator('.vditor-preview:visible').first()
        await view.getByRole('heading',{name:d.marker,exact:true}).first().waitFor()
        ck('opens-intended-deep-link',new URL(page.url()).searchParams.get('doc'),d.id)
        ck('committed-document-location',await page.locator('.guest-location').getAttribute('title'),d.root+'/'+d.rel)
        const proof=await view.evaluate((e,marker)=>({
          end:[...e.querySelectorAll('p')].at(-1)?.textContent,
          row:e.querySelector('tbody tr td')?.textContent,
          renderedCode:e.querySelector('pre')?.textContent?.includes('// '+marker)??false,
          taskReadOnly:[...e.querySelectorAll('input[type=checkbox]')].length===2&&[...e.querySelectorAll('input[type=checkbox]')].every(c=>c.disabled||c.readOnly)
        }),d.marker)
        ck('full-content-tail',proof.end,'结尾 '+d.marker)
        ck('table-cell',proof.row,d.marker)
        ck('code-text',proof.renderedCode,true)
        ck('task-checkboxes-readonly',proof.taskReadOnly,true)
        ck('tab-title-without-extension',await page.title(),d.file.replace(/\.(md|markdown)$/i,''))
      }
      compare('browser-library-context',scope+'/no-external-network',external,[])
      compare('browser-library-context',scope+'/no-page-errors',errors,[])
      console.log('Verified 30 real browser document opens:',scope)
    }catch(e){issues.push({scope:'browser-library/'+scope,error:e.message});await capture(page,'bulk-'+scope+'-failure').catch(()=>{})}
    finally{await ctx.close()}
  }
}

let failure
try{
 const docs=await makeAtlas(dir),sets=phases(docs),cfg=loadConfig('localmd.example.yaml')
 cfg.roots=rootNames.map((id,i)=>({id,path:path.join(dir,'roots',id),access:i===2?'read':'edit'}))
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.plantuml.enabled=false
 files=new Storage(cfg);await files.start()
 await install(sets[0].policy)
 service=await createVisitorRoutes({files,policy})
 origin=await service.listen({host:'127.0.0.1',port:0});assert.equal(new URL(origin).hostname,'127.0.0.1')
 if(onlyUI||onlyTransitions){
   const lookup=new Map(files.catalog().docs.map(d=>[locationKey(d),d.docId]))
   for(const d of docs){d.id=lookup.get(key(d.root,d.rel));assert.ok(d.id)}
 }else{
   await serverCases(docs,sets)
   console.log('Guest catalog/document matrix passed: '+results.length+' assertions. Starting real browser.')
 }
 browser=await chromium.launch({...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
 if(!onlyTransitions)await uiCases(docs,sets[0],sets[2])
 if(!onlyTransitions&&!onlyUI)await browserCorpus(docs)
 if(!onlyUI){await visitorTransitions({browser,docs,origin,install,compare,capture});await ownerRestart({built,cfg,dir,compare,install,sharefile:policyFile,browser})}
 for(const d of docs)compare('source-integrity',d.root+'/'+d.rel,await readFile(d.abs,'utf8'),d.text)
}catch(e){failure=e;console.error(e)}
finally{
 await browser?.close().catch(()=>{});await service?.close().catch(()=>{});await files?.close().catch(()=>{})
 // Only the unique OS-temp folder created by this process is eligible for cleanup.
 if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('LocalMD-lan-acceptance-'))await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:120})
 const byGroup=Object.fromEntries([...new Set(results.map(r=>r.group))].map(g=>[g,results.filter(r=>r.group===g&&r.pass).length]))
 const artifacts={};for(const name of ['visitor.html','editor.html','editor.sha256',...(await readdir(path.resolve('dist/web/assets'))).filter(n=>/^(visitor|document-links)-/.test(n)).map(n=>'assets/'+n)])artifacts[name]=createHash('sha256').update(await readFile(path.resolve('dist/web',name))).digest('hex');
 const summary={mode:onlyUI?'focused-ui':onlyTransitions?'transitions-only':'full',artifacts,browserVersion:browser?.version(),timestamp:new Date().toISOString(),platform:process.platform,pass:!failure&&!issues.length,checks:results.filter(r=>r.pass).length,byGroup,httpMatrixRequests:http,shots,issues,unverified:['Physical second-device Wi-Fi/Ethernet connection and firewall','Foreground/background Windows tab visibility (controlled lifecycle event tested separately)','Native OS/browser combinations other than the recorded Chrome session'],failure:failure?.message}
 await writeFile(path.join(out,'report.json'),JSON.stringify({summary,results},null,2))
 console.log(JSON.stringify(summary,null,2),'Evidence:',out)
}
if(failure||issues.length)process.exitCode=1
