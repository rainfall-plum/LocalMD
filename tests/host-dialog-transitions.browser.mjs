/** Host modal navigation, native keyboard/pointer focus and file favorites, using the built application.
 * With no arguments runs both themes × normal/reduced motion at 125/150% native Chrome zoom.
 * Optional arguments select a single pair (e.g. light 125 normal) for a low-load run. */
import assert from 'node:assert/strict'
import path from 'node:path'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

const evidence=process.env.LOCALMD_UI_EVIDENCE
const combos=process.argv.length>2?[process.argv.slice(2)]:[['light','125','normal'],['dark','150','normal'],['light','150','reduce'],['dark','125','reduce']]
const wait=async (fn,note)=>{const end=performance.now()+9000;do{if(await fn())return;await new Promise(done=>setTimeout(done,30))}while(performance.now()<end);assert.fail(note)}
const gate=()=>{let open;return {promise:new Promise(resolve=>{open=resolve}),open}}
async function portAt(port=0){const s=net.createServer();await new Promise((resolve,reject)=>s.once('error',reject).listen(port,'127.0.0.1',resolve));const n=s.address().port;await new Promise(r=>s.close(r));return n}
const luminance=c=>{const d=c.match(/[\d.]+/g).slice(0,3).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);return .2126*d[0]+.7152*d[1]+.0722*d[2]}
const contrast=(a,b)=>{const c=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (c[0]+.05)/(c[1]+.05)}
for(const [theme,zoom,motion] of combos){
  const run=[theme,zoom,motion].join('-'),dir=await mkdtemp(path.join(tmpdir(),'LocalMD-host-nav-')),notes=path.join(dir,'notes')
  const A='# Sample A\n\nIsolated original A.\n',B='# Sample B\n\nOnly Target Word Here.\n',fileA=path.join(notes,'A.md'),fileB=path.join(notes,'B.md')
  let service,ctx,port,release
  const log={run,reads:[],actions:[],errors:[],frames:{},colors:{},screenshots:[],cleanup:{}}
  try{
    await mkdir(notes);await writeFile(fileA,A);await writeFile(fileB,B);await utimes(fileA,new Date(),new Date(Date.now()+10000))
    const cfg=loadConfig('localmd.example.yaml');cfg.server.port=port=await portAt();cfg.roots=[{id:'notes',path:notes,access:'edit'}]
    Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.ui.mode='sv';cfg.save.mode='manual'
    service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
    ctx=await chromium.launchPersistentContext(path.join(dir,'chrome'),{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true,locale:'zh-CN',colorScheme:theme,reducedMotion:motion==='reduce'?'reduce':'no-preference',viewport:{width:1440,height:900}})
    const page=ctx.pages()[0];page.setDefaultTimeout(9000);await page.goto('chrome://settings/appearance')
    const zoomPick=page.locator('select').filter({has:page.getByRole('option',{name:zoom+'%',exact:true})}).first()
    await zoomPick.selectOption({label:zoom+'%'})
    await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{log.errors.push('unexpected external request');return r.abort()})
    page.on('pageerror',err=>log.errors.push(err.message))
    page.on('response',r=>{const u=new URL(r.url());if(!u.pathname.startsWith('/api/'))return
      const m=r.request().method(),v={m,url:u.pathname,s:r.status()}
      if(m==='GET')log.reads.push(v);else log.actions.push(v)})
    await ctx.addInitScript(()=>{if(top!==self)return;window.sampleNavigation=()=>{
      const frames=[];const start=performance.now();let id
      const sample=()=>{const d=document.querySelector('dialog:modal'), shell=document.querySelector('.workspace-shell')
        const paint=shell?getComputedStyle(shell,'::after'):null
        frames.push({ms:Math.round(performance.now()-start),dialogs:document.querySelectorAll('dialog:modal').length,
          page:d?.querySelector('h2')?.textContent,opacity:paint?+paint.opacity:null,focus:document.activeElement?.tagName,
          effects:d?Array.from(d.children).flatMap(c=>c.getAnimations().filter(a=>a.effect?.getKeyframes().some(k=>k.opacity!==undefined) && a.effect.getTiming().duration>0 && a.effect.getTiming().duration<=150).map(()=>1)).length:0})
        if(frames.length<125)id=requestAnimationFrame(sample)}
      id=requestAnimationFrame(sample);window.finishNavigation=()=>{cancelAnimationFrame(id);return frames}
    }})
    await page.goto(service.ticket());const d=page.locator('dialog[open]'), b=(name,root=page)=>root.getByRole('button',{name,exact:true}),item=n=>page.getByRole('menuitem',{name:n,exact:true})
    const area=page.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible'), crumb=page.locator('.breadcrumb [aria-current=page]')
    await crumb.filter({hasText:'A.md'}).waitFor();await area.waitFor();const firstId=new URL(page.url()).searchParams.get('doc')
    const actual=await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio]);log.viewport=actual;assert.ok(Math.abs(actual[2]- +zoom/100)<.02)
    assert.equal(await page.locator('html').getAttribute('data-theme'),theme)
    const sample=async(tag,act)=>{await page.evaluate(()=>window.sampleNavigation());await act()
      await page.evaluate(()=>new Promise(res=>setTimeout(res,150)));const f=await page.evaluate(()=>window.finishNavigation());log.frames[tag]=f
      assert.ok(f.length>0&&f.every(x=>x.dialogs<=1),'no overlapping modals: '+tag);return f}
    const snap=async tag=>{if(!evidence)return;await mkdir(evidence,{recursive:true})
      const fn=run+'-'+tag+'.png';await page.screenshot({path:path.join(evidence,fn)});log.screenshots.push(fn)}
    const h=(title)=>d.getByRole('heading',{name:title,exact:true}).first().waitFor()
    const opened=async n=>{await b(n).click();await d.waitFor()}
    const close=async()=>{await page.keyboard.press('Escape');await d.waitFor({state:'hidden'})}
    const category=async name=>{const tab=d.getByRole('tab',{name,exact:true});await tab.click();await d.getByRole('tabpanel',{name,exact:true}).waitFor()}
    const settingsAt=async name=>{await opened('设置');await category(name)}
    const geo=()=>d.evaluate(el=>{const r=el.getBoundingClientRect();return {top:r.top,height:r.height,width:r.width,inside:r.left>=0&&r.top>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1}})
    const request=(m,suffix)=>page.waitForResponse(r=>r.request().method()===m&&new URL(r.url()).pathname.endsWith(suffix))
    const count=(m,s)=>log.actions.filter(r=>r.m===m&&r.url.endsWith(s)).length
    const shell=page.locator('.workspace-shell'),veil=()=>shell.evaluate(e=>{const c=getComputedStyle(e,'::after');return [c.visibility,+c.opacity,c.pointerEvents,c.transitionDuration]})
    await area.click();await area.press('Control+End');await page.keyboard.type('UNSAVED-R093')
    const draft=await area.inputValue();assert.ok(draft.includes('UNSAVED-R093'));const marker=await area.evaluate(e=>(e.dataset.testIdentity='same-editor',e.selectionStart))
    const incoming=await sample('page-to-settings',()=>opened('设置'));assert.ok(incoming.some(f=>f.dialogs===1))
    if(motion==='reduce'){assert.ok(incoming.every(f=>!f.effects));assert.equal((await veil())[3].split(',').every(x=>parseFloat(x)===0),true)}
    else assert.ok(incoming.some(f=>f.effects>0),'pane has short presentation')
    const ca=await geo(),backdrop=await d.evaluate(el=>getComputedStyle(el,'::backdrop').backgroundColor);assert.match(backdrop,/rgba\(0, 0, 0, 0\)|transparent/)
    assert.deepEqual((await veil()).slice(0,3),['visible',1,'none'])
    await d.getByRole('tab',{name:'文档目录',exact:true}).click();await d.getByRole('tabpanel',{name:'文档目录'}).waitFor();assert.deepEqual(await geo(),ca)
    await d.getByRole('tab',{name:'外观',exact:true}).click();await d.getByRole('tabpanel',{name:'外观'}).waitFor();await snap('preferences')
    const outgoing=await sample('settings-to-page',async()=>{await close();assert.ok(await b('设置').evaluate(e=>e===document.activeElement))
      assert.ok(await b('设置').evaluate(e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}))})
    assert.equal(outgoing.at(-1).dialogs,0);assert.equal((await veil())[1],0)
    assert.equal(await area.inputValue(),draft);assert.equal(await area.evaluate(e=>e.dataset.testIdentity),'same-editor');assert.equal(await area.evaluate(e=>e.selectionStart),marker)
    await settingsAt('工作区');const home=await geo();const route='**/api/library/usage';const received=gate(),hold=gate();release=hold.open
    await page.route(route,async r=>{const res=await r.fetch();received.open();await hold.promise;try{await r.fulfill({response:res})}finally{await res.dispose()}},{times:1})
    const switchFrames=await sample('library-to-maintenance',async()=>{await category('存储与维护');await h('存储与维护');await received.promise;await d.getByRole('status').filter({hasText:'正在读取'}).waitFor()})
    assert.ok(switchFrames.every((x,i)=>x.dialogs===1&&(!i||x.opacity>=switchFrames[i-1].opacity-.001))&&switchFrames.at(-1).opacity===1,'backdrop stays single and stable within one panel')
    const loading=await geo();assert.ok(Math.abs(home.height-loading.height)<1);assert.ok(loading.inside)
    await snap('maintenance-pending');hold.open();release=undefined;await b('检查文档和图片',d).waitFor();const ready=await geo();log.library={home,loading,ready}
    await category('工作区');await category('存储与维护');assert.ok(await d.getByRole('tab',{name:'存储与维护',exact:true}).evaluate(e=>e===document.activeElement))
    await b('回收站',d).click();await d.getByText('回收站为空',{exact:true}).waitFor();assert.equal(await d.locator('[data-loading]').count(),0)
    await b('返回存储与维护',d).click();assert.ok(await b('回收站',d).evaluate(e=>e===document.activeElement));await category('文档目录')
    const changed=await sample('library-to-search',async()=>{await b('全文搜索',d).click();await h('全文搜索');assert.ok(await d.getByRole('textbox',{name:'搜索正文'}).evaluate(e=>e===document.activeElement))})
    assert.ok(changed.every(x=>x.dialogs===1&&x.opacity===1),'native panel replacement never uncovers page')
    await d.getByRole('button',{name:'输入即搜',exact:true}).click();await d.getByRole('group',{name:'打开结果模式'}).getByRole('button',{name:'分屏预览',exact:true}).click()
    const s=d.getByRole('textbox',{name:'搜索正文'});await s.fill('Target Word');const searchDone=request('POST','/library/search');await s.press('Enter');assert.equal((await searchDone).status(),200)
    await d.locator('[data-hit]').first().waitFor();await s.press('ArrowDown');await page.keyboard.press('Enter');await d.waitFor({state:'hidden'})
    await crumb.filter({hasText:'B.md'}).waitFor();const secondId=new URL(page.url()).searchParams.get('doc');assert.notEqual(firstId,secondId)
    await wait(()=>area.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)==='Target Word'),'search selected correct text')
    assert.ok(log.reads.some(r=>r.s===200&&r.url==='/api/docs/'+secondId));assert.equal(count('POST','/library/search'),1)
    // These are workspace actions, not a browser-history shortcut. Follow the
    // actual buttons both ways and verify the previous unsaved editor survives.
    await settingsAt('工作区');await b('后退',d).click();await d.waitFor({state:'hidden'})
    await crumb.filter({hasText:'A.md'}).waitFor();assert.equal(await area.inputValue(),draft)
    await settingsAt('工作区');await b('前进',d).click();await d.waitFor({state:'hidden'})
    await crumb.filter({hasText:'B.md'}).waitFor()
    assert.equal(new URL(page.url()).searchParams.get('doc'),secondId);assert.equal(await readFile(fileA,'utf8'),A)
    const row=page.locator('button.file-row[data-menu-doc="'+secondId+'"]').filter({visible:true}).first()
    await row.click({button:'right'});const add=item('添加收藏');const layout=await add.boundingBox()
    const paint=e=>{const svg=e.querySelector('svg'),button=getComputedStyle(e),menu=getComputedStyle(e.closest('[role=menu]')),icon=getComputedStyle(svg)
      return {text:button.color,fill:icon.fill,icon:icon.color,bg:menu.backgroundColor}}
    const plain=await add.evaluate(paint);assert.equal(plain.fill,'none')
    const added=request('PUT','/library/settings');await add.click();assert.equal((await added).status(),200)
    await page.locator('.sidebar-favorites [data-menu-doc="'+secondId+'"]').waitFor()
    await row.press('Shift+F10');const remove=item('取消收藏'),saved=await remove.evaluate(paint)
    assert.notEqual(saved.text,plain.text);assert.notEqual(saved.icon,plain.icon);assert.equal(saved.fill,saved.icon)
    assert.ok(contrast(saved.text,saved.bg)>=4.5);assert.ok(contrast(saved.icon,saved.bg)>=3);log.colors={plain,saved,ratio:contrast(saved.text,saved.bg)}
    assert.ok(Math.abs((await remove.boundingBox()).height-layout.height)<=1);await snap('favorite-active')
    const fileOps=count('POST','/library/files');await item('复制文档').click();await h('复制文档')
    const pathField=d.getByRole('textbox',{name:'目标相对路径'});await pathField.fill('copy');const copied=request('POST','/library/files');await pathField.press('Enter')
    assert.equal((await copied).status(),200);await crumb.filter({hasText:'copy.md'}).waitFor();assert.equal(await readFile(path.join(notes,'copy.md'),'utf8'),B);assert.equal(count('POST','/library/files'),fileOps+1)
    await settingsAt('文档目录');await b('新建文件夹',d).click();await h('新建文件夹');await page.keyboard.press('Escape');await h('设置');
    assert.ok(await b('新建文件夹',d).evaluate(e=>e===document.activeElement),'cancelled child returns to its action');await close();assert.equal(count('POST','/library/files'),fileOps+1)
    await settingsAt('文档目录');await b('新建文档',d).click();await h('新建文档');await pathField.fill('copy');const conflict=request('POST','/library/files');await pathField.press('Enter')
    assert.equal((await conflict).status(),409);assert.equal(await pathField.inputValue(),'copy')
    await pathField.fill('created');const created=request('POST','/library/files');await pathField.press('Enter')
    assert.equal((await created).status(),200);await crumb.filter({hasText:'created.md'}).waitFor();assert.equal(count('POST','/library/files'),fileOps+3);assert.notEqual(new URL(page.url()).searchParams.get('doc'),secondId)
    await page.locator('button.file-row[data-menu-doc="'+firstId+'"]').filter({visible:true}).first().click();await crumb.filter({hasText:'A.md'}).waitFor();assert.equal(await area.inputValue(),draft)
    assert.equal(await readFile(fileA,'utf8'),A);assert.equal(await readFile(fileB,'utf8'),B);assert.equal(count('PUT','/content'),0)
    await page.reload();await crumb.waitFor();const fav=page.locator('.sidebar-favorites button[data-menu-doc="'+secondId+'"]')
    await fav.press('Shift+F10');const removed=request('PUT','/library/settings');await item('取消收藏').press('Enter');assert.equal((await removed).status(),200)
    await wait(async()=>await fav.count()===0,'real removal from saved preferences')
    if(theme==='light'&&motion==='normal'){
      // Resizing during a slow read must not push the close button outside, or
      // leave the next view fixed at a stale size. A late response must not navigate.
      await settingsAt('工作区');const arrived=gate(),late=gate();release=late.open
      await page.route('**/api/library/usage',async r=>{const res=await r.fetch();arrived.open();await late.promise
        try{await r.fulfill({response:res})}catch(e){if(!r.request().failure()&&!/closed|cancel|abort/i.test(String(e)))throw e}finally{await res.dispose()}},{times:1})
      await category('存储与维护');await arrived.promise
      await page.setViewportSize({width:1024,height:600});assert.ok((await geo()).inside)
      await category('工作区');late.open();release=undefined;await h('工作区')
      assert.equal(await d.locator('[data-loading]').count(),0);assert.equal(await d.getByRole('status').filter({hasText:'正在读取'}).count(),0);await page.setViewportSize({width:1440,height:900})
      // Re-dispatch a real unrelated page command immediately after keyboard
      // dismissal; the exit shade may still be visible but must not intercept.
      const homeBtn=await b('设置').boundingBox();await page.keyboard.press('Escape')
      await page.mouse.click(homeBtn.x+homeBtn.width/2,homeBtn.y+homeBtn.height/2);await h('设置')
      await page.mouse.click(2,2);await d.waitFor({state:'hidden'});await b('设置').click();await h('设置')
      await b('关闭对话框',d).click();await d.waitFor({state:'hidden'})
      // A terminal read failure replaces the loading state inside the same
      // loading shell. Retrying is a read; no file content is touched.
      await settingsAt('工作区');const full=await geo()
      await page.route('**/api/library/usage',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'R093 synthetic read failure'})}),{times:1})
      await category('存储与维护');await b('重试',d).waitFor()
      assert.equal(await d.locator('[data-loading]').count(),0);assert.equal(await d.getByRole('status').filter({hasText:'正在读取'}).count(),0);assert.deepEqual(await geo(),full,'terminal error replaces loading but does not resize shared settings frame')
      await b('重试',d).press('Enter');await b('检查文档和图片',d).waitFor();await close()
    }
    assert.deepEqual(log.errors,[]);assert.equal(ctx.pages().length,1)
    console.log('PASS',run,actual,'loading height',home.height,loading.height,ready.height,'favorite contrast',log.colors.ratio.toFixed(2))
  }finally{
    release?.();if(ctx){for(const p of ctx.pages())await p.close({runBeforeUnload:false});log.cleanup.pages=ctx.pages().length;await ctx.close()}
    await service?.close();if(port)log.cleanup.rebound=(await portAt(port))===port
    if(path.dirname(dir)===tmpdir()&&path.basename(dir).startsWith('LocalMD-host-nav-'))await rm(dir,{recursive:true,force:true,maxRetries:4})
    if(evidence){await mkdir(evidence,{recursive:true});await writeFile(path.join(evidence,run+'.json'),JSON.stringify(log,null,2))}
  }
}
