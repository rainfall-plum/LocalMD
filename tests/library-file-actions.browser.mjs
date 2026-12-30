// Real Chromium and production UI; only synthetic content in the temporary root.
import assert from 'node:assert/strict'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,rm,utimes,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const project=process.cwd(), tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-file-forms-'))
const root=path.join(tmp,'notes'), long='城市博物馆材料编目与交接说明'.repeat(4)+'.md'
const before=process.env.LOCALMD_VISUAL_BASELINE==='1',shots=process.env.LOCALMD_ACTION_SCREENSHOTS
let server,browser
try {
  await mkdir(root);await mkdir(path.join(root,'编目','年度'),{recursive:true})
  for(const [name,body] of [['索引.md','# 资料目录'],[long,'Fixture original\n'],['编目/记录.md','Demo'],['编目/年度/清单.v2.markdown','Fixture markdown\n'],['待整理.md','# 明信片\n']])await writeFile(path.join(root,name),body)
  await utimes(path.join(root,'索引.md'),new Date(),new Date(Date.now()+1000))
  const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await readFile('localmd.example.yaml','utf8'))
  const {createServer:netServer}=await import('node:net')
  const port=await new Promise((resolve,reject)=>{const s=netServer().on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})
  cfg.server.port=port;cfg.roots=[{id:'文库',path:root,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.plantuml.enabled=false
  cfg.lan={host:'192.0.2.1',port:17682,sharesFile:path.join(tmp,'shares.yaml')}
  await writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
  if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  server=await createServer(cfg);await server.app.listen({port,host:'127.0.0.1'})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
  for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[1024,768],[390,844]])for(const theme of ['light','dark']){
    if(before && width!==1440)continue
    const ctx=await browser.newContext({viewport:{width,height},colorScheme:theme})
    try{
      const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(8000)
      const b=(name)=>page.getByRole('button',{name,exact:true}),dialog=page.getByRole('dialog'),menu=page.locator('.workspace-context')
      const item=name=>menu.getByRole('menuitem',{name,exact:true})
      const rootRow=page.locator('[data-menu-folder="文库"]')
      async function drawer(){if(await b('展开侧栏').isVisible())await b('展开侧栏').click()}
      async function createViaNav(){
        await drawer()
        if(before)await page.locator('footer.side-bottom').getByRole('button',{name:'文库',exact:true}).click()
        else {await page.locator('footer.side-bottom').getByRole('button',{name:'设置',exact:true}).click();await dialog.getByRole('tab',{name:'文档目录',exact:true}).click()}
        await dialog.getByRole('button',{name:'新建文档',exact:true}).click();await dialog.getByRole('textbox').waitFor()
      }
      const shot=async id=>{if(!shots || !(width===1440 || !before && width===390))return;await mkdir(shots,{recursive:true});await page.screenshot({path:path.join(shots,(before?'before':'after')+'-'+id+'-'+theme+'-'+width+'.png'),animations:'disabled'})}
      const rects=async(el)=>{const g=await el.boundingBox();assert.ok(g && g.x>=0 && g.y>=0 && g.x+g.width<=width+1 && g.y+g.height<=height+1);return g}
      await page.goto(server.ticket());await page.locator('.breadcrumb [aria-current=page]').waitFor();await page.frameLocator('iframe.lmd-editor').locator('.vditor-toolbar').waitFor()
      await createViaNav()
      await dialog.getByRole('combobox',{name:'文档模板'}).waitFor()
      await rects(dialog);await shot('create')
      if (!before){
        const entry=dialog.getByRole('textbox'),submit=dialog.getByRole('button',{name:'新建文档',exact:true})
        assert.ok(await entry.evaluate(e=>e===document.activeElement));assert.ok(await submit.isDisabled())
        const picker=dialog.getByRole('combobox',{name:'文档模板'})
        const box=await picker.boundingBox(), rootBox=await dialog.getByRole('combobox',{name:'文档根目录'}).boundingBox()
        assert.ok(box && rootBox && Math.abs(box.x-rootBox.x)<1 && Math.abs(box.width-rootBox.width)<1,'aligned choice columns')
        await picker.click()
        const option=page.getByRole('option').nth(1);await option.waitFor()
        await rects(option);await shot('templates')
        await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter')
        assert.notEqual((await picker.textContent()).trim(),'空白文档')
        await entry.fill('索引');await entry.press('Enter')
        await dialog.getByRole('alert').waitFor();assert.equal(await entry.inputValue(),'索引');assert.equal(await readFile(path.join(root,'索引.md'),'utf8'),'# 资料目录')
      }
      if(before)await page.keyboard.press('Escape');else await page.mouse.click(2,2)
      if(!before){
        await page.getByRole('dialog',{name:'设置',exact:true}).waitFor()
        assert.equal(await dialog.getByRole('tab',{name:'文档目录',exact:true}).getAttribute('aria-selected'),'true')
        await dialog.getByRole('button',{name:'新建文档',exact:true}).and(page.locator(':focus')).waitFor()
        await page.keyboard.press('Escape')
      }
      await dialog.waitFor({state:'hidden'});await drawer()
      if(await rootRow.getAttribute('aria-expanded')!=='true')await rootRow.click()
      const row=page.locator('.tree-body button[data-menu-doc]').filter({hasText:'城市博物馆'}).first()
      await row.press('Shift+F10');await item('重命名').click();await rects(dialog);await shot('rename')
      const nameBox=dialog.getByRole('textbox');assert.equal(await nameBox.inputValue(),long)
      if(!before){assert.equal(await nameBox.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),long.slice(0,-3));assert.ok(await dialog.getByRole('button',{name:'重命名',exact:true}).isDisabled())}
      await nameBox.press('Escape')
      for(const label of ['复制文档','移动文档','移到回收站']){
        await row.press('Shift+F10');await item(label).click();await rects(dialog)
        assert.ok(await dialog.getByText(long,{exact:false}).first().isVisible())
        if(label==='移到回收站'){
          if(!before){
            const full=dialog.locator('.file-trash-path')
            assert.equal(await full.textContent(),'文库/'+long)
            assert.ok(await full.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1),'full destructive path visible')
          }
          await shot('trash')
        }
        if(before)await dialog.getByRole('button',{name:'取消',exact:true}).click()
        else await page.mouse.click(2,2)
        await dialog.waitFor({state:'hidden'})
      }
      assert.equal(await readFile(path.join(root,long),'utf8'),'Fixture original\n')
      await rootRow.press('Shift+F10');await item('目录排序…').click()
      if(!before){
        assert.ok(await item('返回目录菜单').evaluate(e=>e===document.activeElement))
        await item('返回目录菜单').press('ArrowDown');assert.ok(await item('固定当前目录排序').evaluate(e=>e===document.activeElement))
      }
      await shot('sort')
      if(!before){
        await page.keyboard.press('ArrowLeft');assert.ok(await item('目录排序…').evaluate(e=>e===document.activeElement))
        await page.keyboard.press('ArrowRight');await page.keyboard.press('Escape')
        assert.ok(await item('目录排序…').evaluate(e=>e===document.activeElement))
      }
      if (!before && width===1440 && theme==='light') {
        await page.keyboard.press('Escape')
        const tree=page.locator('aside > .tree-body')
        const file=name=>tree.getByRole('button',{name,exact:true})
        const folder=name=>tree.locator('[data-menu-folder="文库/'+name+'"]')
        async function act(owner,label,value){
          await owner.press('Shift+F10');await item(label).click()
          if(value!==undefined){const input=dialog.getByRole('textbox');await input.fill(value);await input.press('Enter')}
          else await dialog.getByRole('button',{name:label,exact:true}).click()
          await dialog.waitFor({state:'hidden'})
        }
        await act(rootRow,'新建文件夹','备查')
        await act(folder('备查'),'重命名','归档')
        await act(file('待整理.md'),'复制文档','归档/副本')
        assert.equal(await readFile(path.join(root,'归档/副本.md'),'utf8'),'# 明信片\n')
        if(await folder('归档').getAttribute('aria-expanded')==='true')await folder('归档').click()
        await act(file('待整理.md'),'移动文档','归档/待整理')
        await file('待整理.md').waitFor({state:'detached'})
        assert.ok(await rootRow.evaluate(el=>el===document.activeElement),'moving into a collapsed folder returns focus to the source parent')
        assert.equal(await folder('归档').getAttribute('aria-expanded'),'false')
        await assert.rejects(readFile(path.join(root,'待整理.md')),{code:'ENOENT'})
        if(await folder('归档').getAttribute('aria-expanded')!=='true')await folder('归档').click()
        async function renameLeaf(owner,name,next,isFolder=false){
          const oldId=await owner.getAttribute('data-menu-doc')
          await owner.press('Shift+F10');await item('重命名').click()
          const input=dialog.getByRole('textbox',{name:isFolder?'文件夹名':'文件名'})
          assert.equal(await input.inputValue(),name)
          assert.equal(await input.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),isFolder?name:name.slice(0,name.lastIndexOf('.')))
          assert.ok(!(await dialog.innerText()).includes('文库/'),'no parent path in rename panel')
          assert.ok(await dialog.getByRole('button',{name:'重命名',exact:true}).isDisabled())
          await input.fill(next);await input.press('Enter');await dialog.waitFor({state:'hidden'})
          return oldId
        }
        const movedId=await renameLeaf(file('待整理.md'),'待整理.md','馆藏')
        await file('馆藏.md').waitFor()
        assert.equal(await file('馆藏.md').getAttribute('data-menu-doc'),movedId)
        assert.equal(await readFile(path.join(root,'归档/馆藏.md'),'utf8'),'# 明信片\n')
        await act(file('馆藏.md'),'移到回收站')
        await assert.rejects(readFile(path.join(root,'归档/馆藏.md')),{code:'ENOENT'})
        await page.locator('footer.side-bottom').getByRole('button',{name:'设置',exact:true}).click();await dialog.getByRole('tab',{name:'存储与维护',exact:true}).click()
        await dialog.getByRole('button',{name:'回收站',exact:true}).click()
        await dialog.getByRole('button',{name:'还原',exact:true}).click()
        await dialog.getByText('回收站为空',{exact:true}).waitFor()
        assert.equal(await readFile(path.join(root,'归档/馆藏.md'),'utf8'),'# 明信片\n')
        await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
        if(await folder('编目').getAttribute('aria-expanded')!=='true')await folder('编目').click()
        await renameLeaf(folder('编目/年度'),'年度','年度资料',true)
        await folder('编目/年度资料').waitFor()
        assert.equal(await readFile(path.join(root,'编目/年度资料/清单.v2.markdown'),'utf8'),'Fixture markdown\n')
        if(await folder('编目/年度资料').getAttribute('aria-expanded')!=='true')await folder('编目/年度资料').click()
        const nestedId=await renameLeaf(file('清单.v2.markdown'),'清单.v2.markdown','清单.v3')
        await file('清单.v3.markdown').waitFor()
        assert.equal(await file('清单.v3.markdown').getAttribute('data-menu-doc'),nestedId)
        assert.equal(await readFile(path.join(root,'编目/年度资料/清单.v3.markdown'),'utf8'),'Fixture markdown\n')
        await renameLeaf(file('清单.v3.markdown'),'清单.v3.markdown','清单.v4.md')
        await file('清单.v4.md').waitFor()
        assert.equal(await file('清单.v4.md').getAttribute('data-menu-doc'),nestedId)
        assert.equal(await readFile(path.join(root,'编目/年度资料/清单.v4.md'),'utf8'),'Fixture markdown\n')
      }
      assert.deepEqual(errors,[]);console.log('PASS file operations',width,height,theme,before?'baseline':'candidate')
    }finally{await ctx.close()}
  }
}finally{process.chdir(project);await browser?.close();await server?.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})}
