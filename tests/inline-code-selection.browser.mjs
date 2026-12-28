// Real Chrome, isolated loopback library, all notes created by the UI.
// Regression: a complete visible selection containing escaped literal ticks
// must become inline code; partial/ambiguous selected escape must preserve text.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const tick=String.fromCharCode(96),slash=String.fromCharCode(92)
const base='printf '+slash+tick+'ok'+slash+tick,visible='printf '+tick+'ok'+tick
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-inline-selection-'))
const notes=path.join(tmp,'notes')
let service,browser
const errors=[],outside=[]
try{
  await fs.mkdir(notes)
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'test',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan.sharesFile=path.join(tmp,'shares-disabled.yaml');cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.save.mode='manual'
  cfg.server.port=await new Promise((ok,no)=>{const s=net.createServer().on('error',no);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
  assert.notEqual(cfg.server.port,17680)
  service=await createServer(cfg);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  for(const [id,action,partial] of [['button','button',false],['hotkey','hotkey',false],['partial','button',true],['plain','button',false]]){
    if(process.env.QA_INLINE_ONLY&&process.env.QA_INLINE_ONLY!==id)continue
    const ctx=await browser.newContext({viewport:{width:1366,height:860}})
    try{
      await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{outside.push(r.request().url());return r.abort()})
      const p=await ctx.newPage();p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(id+': '+e.message))
      const f=p.frameLocator('iframe.lmd-editor'),b=(name,s=p)=>s.getByRole('button',{name,exact:true})
      const key=async(...ks)=>{for(const k of ks)await p.keyboard.press(k)}
      const input=s=>p.keyboard.insertText(s)
      const pane=f.locator('.vditor-wysiwyg > .vditor-reset:visible'),sv=f.locator('textarea.vditor-sv:visible')
      const mode=async(name)=>{await b(name==='sv'?'分屏预览':'所见即所得').click();await f.locator('html[data-mode='+name+']').waitFor({state:'attached'});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()}
      const toolbar=async()=>{const ctl=f.locator('.vditor-toolbar button[data-type="inline-code"]');if(!await ctl.isVisible()){const more=f.getByText('更多格式',{exact:true});if(await more.isVisible())await more.click()}await ctl.click()}
      const source=id==='plain'?'ordinary text':base
      const expected=id==='plain'?'ordinary text':visible
      await p.goto(service.ticket())
      await p.locator('footer.side-bottom').getByRole('button',{name:'设置',exact:true}).click()
      const settings=p.getByRole('dialog',{name:'设置',exact:true})
      await settings.getByRole('tab',{name:'文档目录',exact:true}).click();await b('新建文档',settings).click()
      const dialog=p.getByRole('dialog',{name:'新建文档',exact:true}),field=dialog.getByRole('textbox',{name:'目标相对路径'})
      await field.click();await input('inline-selection-'+id);await b('新建文档',dialog).click();await dialog.waitFor({state:'hidden'})
      if(await b('关闭对话框',settings).isVisible())await b('关闭对话框',settings).click()
      await key('Control+k');const search=p.getByRole('combobox').first();await search.click();await input('inline-selection-'+id+'.md')
      await p.getByRole('option').filter({hasText:'inline-selection-'+id+'.md'}).first().click();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
      await mode('sv');await sv.click();await key('Control+a');await input('PRE-SENTINEL\n\n'+source+'\n\nPOST-SENTINEL')
      await mode('wysiwyg')
      const target=pane.locator('p').filter({hasText:id==='plain'?'ordinary text':'printf'})
      await target.click();await key('End')
      if(partial){for(let i=0;i<4;i++)await key('Shift+ArrowLeft')}
      else await key('Shift+Home')
      const selected=await pane.evaluate(e=>e.ownerDocument.getSelection()?.toString()??'')
      if(partial)assert.equal(selected,tick+'ok'+tick,'exact partial literal selection')
      else assert.equal(selected,expected,'exact whole visible paragraph selected')
      console.log('BEFORE '+JSON.stringify(await pane.evaluate(e=>{const s=e.ownerDocument.getSelection(),r=s.getRangeAt(0);return {html:e.innerHTML,selected:s.toString(),rangeString:r.toString(),start:r.startContainer.nodeValue??r.startContainer.nodeName,startOffset:r.startOffset,end:r.endContainer.nodeValue??r.endContainer.nodeName,endOffset:r.endOffset,ancestor:r.commonAncestorContainer.nodeName,editable:e.isContentEditable}})))
      if(action==='hotkey')await key('Control+g');else await toolbar()
      console.log('AFTER '+JSON.stringify({html:await pane.evaluate(e=>e.innerHTML),body:(await f.locator('body').innerText()).slice(-1100),errors}))
      const protectedSelection=partial||(id!=='plain'&&!await target.locator('code').count())
      if(protectedSelection){
        await f.getByText(/无法安全.*行内代码.*原文/).first().waitFor()
        assert.equal(await target.locator('code').count(),0,'protection must not partially convert')
        await mode('sv')
        const original='PRE-SENTINEL\n\n'+source+'\n\nPOST-SENTINEL'
        assert.equal((await sv.inputValue()).trim(),original)
        await key('Control+s');await p.getByText(/^(已同步|已写入原文件)( |$)/).first().waitFor({timeout:10000})
        await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await mode('sv')
        assert.equal((await sv.inputValue()).trim(),original,'explicitly protected source survives save/reopen unchanged')
        console.log('PROTECTED '+id+' explicit tip; source + save/reopen unchanged')
      }else{
        const code=target.locator('code');await code.waitFor()
        assert.equal(await code.textContent(),expected,'literal code value, no hidden backslash')
        assert.equal(await pane.locator('p').filter({hasText:'PRE-SENTINEL'}).innerText(),'PRE-SENTINEL')
        assert.equal(await pane.locator('p').filter({hasText:'POST-SENTINEL'}).innerText(),'POST-SENTINEL')
        await mode('sv')
        const raw=(await sv.inputValue()).trim()
        const chunks=raw.split('\n\n');assert.equal(chunks.length,3);assert.equal(chunks[0],'PRE-SENTINEL');assert.equal(chunks[2],'POST-SENTINEL')
        const mark=chunks[1].match(/^(\x60+)/)?.[0];assert.ok(mark);assert.equal(mark.length,id==='plain'?1:2)
        assert.ok(chunks[1].endsWith(mark));assert.equal(chunks[1].slice(mark.length,-mark.length).trim(),expected)
        await key('Control+s');await p.getByText(/^(已同步|已写入原文件)( |$)/).first().waitFor({timeout:10000})
        await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await mode('sv');assert.equal((await sv.inputValue()).trim(),raw)
        await mode('wysiwyg');assert.equal((await target.locator('code').textContent()).replace(/^\u200b/,''),expected,'reopened code parses correctly; ignore only Vditor internal initial caret sentinel')
      }
      console.log((protectedSelection?'PASS-PROTECTION ':'PASS-CONVERSION ')+id+' actual Chrome UI')
    }finally{await ctx.close()}
  }
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[])
}finally{
 await browser?.close();await service?.close()
 const real=await fs.realpath(tmp),parent=await fs.realpath(os.tmpdir())
 if(path.dirname(real)===parent&&path.basename(real).startsWith('localmd-inline-selection-'))await fs.rm(real,{recursive:true,force:true,maxRetries:4})
}
