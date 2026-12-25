// Production host, real Markdown search API, disposable notes and Chromium profile.
import assert from 'node:assert/strict'
import path from 'node:path'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {mkdir,mkdtemp,rm,unlink,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const temp=await mkdtemp(path.join(tmpdir(),'LocalMD-fullsearch-')), notes=path.join(temp,'notes')
const shots=process.env.LOCALMD_SEARCH_SCREENSHOTS
const folder='交接资料', name='收尾检查与验收清单.md'
let service,browser
try{
  await mkdir(path.join(notes,folder),{recursive:true})
  await writeFile(path.join(notes,folder,name),'# 收尾检查\n\n本周交接：按计划完成。\n交接前将原始记录归档。\n')
  await writeFile(path.join(notes,'项目进度.md'),'# 项目进度\n\n'+Array.from({length:45},(_,i)=>'交接记录 '+(i+1)+'：已核对编号和签名。').join('\n'))
  await mkdir(path.join(notes,'cursor-fixture'))
  for(const n of ['A','B','C','D'])await writeFile(path.join(notes,'cursor-fixture',n+'.md'),'LIVE-CURSOR-CHECK '+n)
  // Enough indexed folders to exercise the windowed selector, without reading production directories.
  await Promise.all(Array.from({length:84},async(_,i)=>{const d=path.join(notes,'分组'+String(i).padStart(2,'0'));await mkdir(d);await writeFile(path.join(d,'样本.md'),'无匹配')}))
  const longFolder='scope-path-'+('very-long-directory-name-'.repeat(4))+'last',longLabel='资料库/'+longFolder
  await mkdir(path.join(notes,longFolder));await writeFile(path.join(notes,longFolder,'sample.md'),'无匹配')
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'资料库',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')})
  Object.assign(cfg.lan,{sharesFile:path.join(temp,'shares.yaml')})
  cfg.plantuml.enabled=false
  const server=net.createServer()
  const port=await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const address=server.address();server.close(()=>resolve(address.port))})})
  cfg.server.port=port
  const cwd=process.cwd();if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT));
  try{service=await createServer(cfg)}finally{process.chdir(cwd)};await service.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  if(shots)await mkdir(shots,{recursive:true})
  const screens=[[1920,1080],[1440,900],[1366,768],[1024,768],[390,844]]
  const verdicts=[]
  for(const [width,height] of screens)for(const colorScheme of ['light','dark']){
    const ctx=await browser.newContext({viewport:{width,height},colorScheme})
    try{
      const errors=[]
      await ctx.addInitScript(()=>{if(self===top)try{localStorage.setItem('localmd.ui.searchAsYouType','false');localStorage.setItem('localmd.ui.searchResultMode','"sv"')}catch{}})
      const page=await ctx.newPage();page.setDefaultTimeout(7500);page.on('pageerror',e=>errors.push(e.message))
      await page.goto(service.ticket());await page.locator('.breadcrumb [aria-current="page"]').waitFor()
      const open=async()=>{await page.keyboard.press('Control+Shift+f');await page.getByRole('dialog',{name:'全文搜索'}).waitFor()}
      await open()
      const dialog=page.getByRole('dialog',{name:'全文搜索'}), input=dialog.getByRole('textbox',{name:'搜索正文'})
      const scope=dialog.getByRole('combobox',{name:'搜索范围'}), hits=dialog.locator('[data-hit]')
      assert.equal(await input.evaluate(el=>el===document.activeElement),true)
      const empty=await dialog.boundingBox()
      assert.ok(width<600||empty.width>=520&&empty.width<=600,'desktop search width')
      assert.ok(empty.height<(width<600?338:290)&&empty.width<=width-12,'compact empty panel')
      assert.equal(await page.locator('html').getAttribute('data-theme'),colorScheme)
      if(shots&&width===1440&&colorScheme==='light')await page.screenshot({path:path.join(shots,'search-empty-1440-light.png')})
      const scopeLabel=dialog.getByText('搜索范围',{exact:true}),modeLabel=dialog.getByText('打开方式',{exact:true}),modeGroup=dialog.getByRole('group',{name:'打开方式',exact:true})
      const scopeBox=await scope.boundingBox(),labelBox=await scopeLabel.boundingBox(),mLabel=await modeLabel.boundingBox(),mGroup=await modeGroup.boundingBox()
      assert.ok(labelBox.x+labelBox.width<scopeBox.x&&Math.abs(labelBox.y+labelBox.height/2-scopeBox.y-scopeBox.height/2)<2,'scope label aligned to the left of its dropdown')
      assert.ok(mLabel.x+mLabel.width<mGroup.x||mLabel.y+mLabel.height<=mGroup.y,'result mode label does not collide with buttons')
      assert.ok(mGroup.x+mGroup.width<=empty.x+empty.width-4&&mLabel.x>=empty.x)
      const rules=dialog.getByRole('group',{name:'匹配方式'}),rulesBox=await rules.boundingBox()
      const filterGap=await dialog.locator('.full-search-filters').evaluate(e=>parseFloat(getComputedStyle(e).columnGap))
      assert.ok(Math.abs(scopeBox.x+scopeBox.width+filterGap-rulesBox.x)<=1.5,'scope must fill the complete remaining space without intersecting fixed matching buttons')
      if(width>=600)assert.ok(scopeBox.width>=270,'desktop scope uses the available row, not the former fixed 150px')
      assert.ok(rulesBox.x+rulesBox.width<=empty.x+empty.width-4)
      assert.equal(await modeGroup.getByRole('button').count(),3)
      assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
      await scope.click()
      const menu=dialog.getByRole('listbox',{name:'搜索范围'})
      await menu.waitFor()
      // Select a path longer than the expanded control. The popup and
      // trigger remain aligned, with the full name in their text/title.
      const catalogResponse=await page.request.get(service.origin+'/api/catalog');assert.equal(catalogResponse.status(),200)
      const catalog=await catalogResponse.json(),index=1+catalog.roots.length+catalog.folders.findIndex(f=>f.rootId+'/'+f.path===longLabel)
      assert.ok(index>1)
      await menu.evaluate((e,i)=>{e.scrollTop=Math.max(0,(i-2)*36)},index)
      const longOption=menu.getByRole('option',{name:longLabel,exact:true})
      await longOption.waitFor()
      const measure=el=>{const span=el.querySelector('span'),r=getComputedStyle(span);return {text:span.textContent,title:el.title,content:span.scrollWidth,shown:span.clientWidth,ellipsis:r.textOverflow,overflow:r.overflow}}
      const optionGeometry=await longOption.evaluate(measure);assert.equal(optionGeometry.title,longLabel);assert.equal(optionGeometry.text,longLabel);assert.ok(optionGeometry.content>optionGeometry.shown&&optionGeometry.ellipsis==='ellipsis'&&optionGeometry.overflow==='hidden')
      const longMenu=await menu.boundingBox();assert.ok(Math.abs(longMenu.x-scopeBox.x)<=1&&Math.abs(longMenu.width-scopeBox.width)<=1&&longMenu.x+longMenu.width<rulesBox.x,'long scope menu preserves both aligned edges and matching buttons')
      await longOption.click();await menu.waitFor({state:'hidden'})
      const selectedGeometry=await scope.evaluate(measure);assert.equal(selectedGeometry.title,longLabel);assert.equal(selectedGeometry.text,longLabel);assert.ok(selectedGeometry.content>selectedGeometry.shown&&selectedGeometry.ellipsis==='ellipsis'&&selectedGeometry.overflow==='hidden')
      assert.deepEqual(await scope.boundingBox(),scopeBox,'choosing a long directory must not move or resize the matching rules')
      for(const label of ['区分大小写','全词匹配','正则表达式'])assert.ok(await dialog.getByRole('button',{name:label,exact:true}).evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))}))
      if(shots&&(width===1440||width===390)&&colorScheme==='light')await page.screenshot({path:path.join(shots,'search-long-scope-'+width+'.png')})
      await scope.click();await scope.press('Home');await scope.press('Enter');assert.equal(await scope.textContent(),'所有目录')
      await scope.click();await menu.waitFor()
      await scope.press('End')
      const last=await scope.getAttribute('aria-activedescendant')
      assert.ok(await page.locator('[role=option]').evaluateAll((nodes,id)=>nodes.some(el=>el.id===id),last))
      assert.ok(await menu.getByRole('option').count()<30,'large folders windowed')
      await page.emulateMedia({forcedColors:'active'})
      const contrastRows=await menu.getByRole('option').evaluateAll(nodes=>nodes.map(el=>{
        const s=getComputedStyle(el);return {current:el.classList.contains('current'),outline:s.outlineStyle,px:parseFloat(s.outlineWidth),border:s.borderTopStyle}
      }))
      assert.ok(contrastRows.some(r=>r.current&&r.outline==='solid'&&r.px>=2),'keyboard-active option needs a visible non-background cue in forced colors')
      assert.ok(contrastRows.filter(r=>!r.current).every(r=>r.outline==='none'&&r.border==='none'),'ordinary options should not gain solid divider bars')
      await page.emulateMedia({forcedColors:'none',colorScheme})
      const box=await menu.boundingBox()
      assert.ok(Math.abs(box.x-scopeBox.x)<=1&&Math.abs(box.width-scopeBox.width)<=1,'scope popup and trigger share both edges')
      assert.ok(box.x>=0&&box.y>=0&&box.x+box.width<=width&&box.y+box.height<=height)
      assert.equal(await menu.evaluate(e=>{const b=e.getBoundingClientRect();return e.contains(document.elementFromPoint(b.left+12,b.top+14))}),true)
      await scope.press('Escape');await menu.waitFor({state:'hidden'});assert.ok(await dialog.isVisible())
      await scope.click();await input.click();await menu.waitFor({state:'hidden'})
      await input.fill('交接');await input.press('Enter')
      await dialog.getByRole('status').filter({hasText:'47 行匹配'}).waitFor()
      assert.equal(await dialog.locator('.search-document').count(),2)
      assert.equal(await dialog.locator('mark').count(),47)
      assert.ok(await dialog.locator('.full-search-results').evaluate(el=>el.scrollHeight>el.clientHeight&&el.scrollWidth<=el.clientWidth+1))
      const many=await dialog.boundingBox()
      assert.ok(many.height>empty.height&&many.height<=height-15)
      assert.ok(await dialog.getByRole('heading',{name:'全文搜索'}).isVisible())
      if(shots&&(width===1440||width===390))await page.screenshot({path:path.join(shots,'search-results-'+width+'-'+colorScheme+'.png')})
      await input.press('ArrowDown');assert.equal(await hits.nth(0).evaluate(e=>e===document.activeElement),true)
      await hits.nth(0).press('End');assert.equal(await hits.last().evaluate(e=>e===document.activeElement),true)
      const viewport=await dialog.locator('.full-search-results').boundingBox(),lastHit=await hits.last().boundingBox()
      assert.ok(lastHit.y+lastHit.height<=viewport.y+viewport.height+1)
      await hits.last().press('Home');await hits.first().press('ArrowUp');assert.equal(await input.evaluate(el=>el===document.activeElement),true)
      await input.fill('不存在的编号');await input.press('Enter');await dialog.getByRole('status').filter({hasText:'没有找到'}).waitFor()
      assert.equal(await hits.count(),0)
      await scope.click()
      await scope.press('Home')
      await scope.press('ArrowDown')
      await scope.press('Enter');assert.equal(await scope.textContent(),'资料库')
      for(const label of ['区分大小写','全词匹配','正则表达式']){
        const b=dialog.getByRole('button',{name:label,exact:true})
        await b.click();assert.equal(await b.getAttribute('aria-pressed'),'true')
      }
      await input.fill('[');await input.press('Enter');await dialog.getByRole('alert').waitFor()
      await dialog.getByRole('button',{name:'清空搜索内容'}).click()
      assert.equal(await input.inputValue(),'');assert.ok(await dialog.getByRole('button',{name:'清空记录'}).isVisible())
      await dialog.getByRole('button',{name:'清空记录'}).click()
      if(width===1440&&colorScheme==='light'){
        // Delayed local response verifies cancellation and that a late job cannot restore stale results.
        let resume,started
        const hold=new Promise(r=>resume=r),seen=new Promise(r=>started=r)
        await page.route('**/api/library/search',async route=>{started();await hold;try{await route.continue()}catch{}},{times:1})
        await input.fill('复核');await input.press('Enter');await seen;await dialog.getByRole('button',{name:'停止'}).click();resume()
        await dialog.getByRole('status').filter({hasText:'搜索已停止'}).waitFor()
      }
      await input.press('Escape');await dialog.waitFor({state:'hidden'})
      await open();await page.mouse.click(2,2);await dialog.waitFor({state:'hidden'})
      await open();await input.fill('本周交接');await input.press('Enter')
      await dialog.getByRole('status').filter({hasText:'1 行匹配'}).waitFor()
      await input.press('ArrowDown');await hits.first().press('Enter');await dialog.waitFor({state:'hidden'})
      const source=page.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
      await source.waitFor();await page.waitForFunction(()=>document.title.includes('收尾检查'))
      await source.evaluate(t=>new Promise((resolve,reject)=>{let tries=0;const check=()=>{if(t.value.slice(t.selectionStart,t.selectionEnd)==='本周交接')resolve(true);else if(tries++>90)reject(Error('未选中命中的正文'));else requestAnimationFrame(check)};check()}))
      if(width===1440 && colorScheme==='light'){
        // A real catalog change can remove hits before, after or under the
        // focused row without a new search. Browser focus and the one tab stop
        // must follow the same document, never the old array position.
        await open()
        await input.fill('LIVE-CURSOR-CHECK');await input.press('Enter')
        await dialog.getByRole('status').filter({hasText:'4 行匹配'}).waitFor()
        const groups=dialog.locator('.search-document'), names=await groups.locator('strong').allTextContents()
        const hit=(i)=>groups.filter({has:page.getByText(names[i],{exact:true})}).locator('[data-hit]')
        const focused=el=>el.evaluate(n=>n===document.activeElement)
        async function remove(i){await unlink(path.join(notes,'cursor-fixture',names[i]));await hit(i).waitFor({state:'detached'})}
        await input.press('ArrowDown');await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown')
        assert.ok(await focused(hit(2)));await remove(0)
        assert.ok(await focused(hit(2)));assert.equal(await hit(2).getAttribute('tabindex'),'0')
        await remove(3);assert.ok(await focused(hit(2)))
        await page.keyboard.press('ArrowUp');assert.ok(await focused(hit(1)))
        await page.keyboard.press('ArrowDown');assert.ok(await focused(hit(2)))
        await remove(2);assert.ok(await focused(input));assert.equal(await hits.count(),1)
        assert.equal(await hits.first().getAttribute('tabindex'),'0')
        await page.keyboard.press('ArrowDown');assert.ok(await focused(hit(1)))
        const manual=dialog.getByRole('button',{name:'全词匹配',exact:true})
        await manual.click();await remove(1);assert.ok(await focused(manual));assert.equal(await hits.count(),0)
        await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
        // Browser-local choices must remain visible even if this disposable
        // browser refuses a storage write. Never silently reset on reopen.
        await page.evaluate(()=>{
          const set=Storage.prototype.setItem
          window.searchDenied=['localmd.ui.searchAsYouType','localmd.ui.searchResultMode']
          Storage.prototype.setItem=function(key,value){if(this===localStorage&&window.searchDenied.includes(key))throw new DOMException('Fixture storage denied','QuotaExceededError');return set.call(this,key,value)}
        })
        await open()
        const live=dialog.locator('button.search-automatic'),mode=dialog.getByRole('group',{name:'打开方式'}).getByRole('button',{name:'即时渲染',exact:true})
        assert.equal(await live.getAttribute('aria-pressed'),'false')
        await live.click();await mode.click()
        await dialog.getByText(/输入即搜、打开方式.*浏览器未保存/).waitFor()
        assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('localmd.ui.searchAsYouType'),localStorage.getItem('localmd.ui.searchResultMode')]),['false','"sv"'])
        await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await open()
        assert.equal(await live.getAttribute('aria-pressed'),'true');assert.equal(await mode.getAttribute('aria-pressed'),'true')
        await dialog.getByText(/浏览器未保存/).waitFor()
        await page.evaluate(()=>{window.searchDenied=['localmd.ui.searchResultMode']})
        await live.click();await live.click()
        await dialog.getByText(/^打开方式.*浏览器未保存/).waitFor()
        await page.evaluate(()=>{window.searchDenied=[]});await mode.click()
        await dialog.getByText(/浏览器未保存/).waitFor({state:'hidden'})
        assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('localmd.ui.searchAsYouType'),localStorage.getItem('localmd.ui.searchResultMode')]),['true','"ir"'])
        await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
      }
      assert.deepEqual(errors,[])
      verdicts.push([width,height,colorScheme,Math.round(empty.width),Math.round(empty.height),Math.round(many.height)])
    }finally{await ctx.close()}
  }
  console.table(verdicts)
  console.log('PASS search geometry/themes, windowed scope, visible keyboard choice, filters/history/abort/error and actual split-source navigation')
}finally{await browser?.close();await service?.close();await rm(temp,{recursive:true,force:true,maxRetries:3})}
