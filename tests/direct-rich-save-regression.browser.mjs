// Additional deployed direct-policy regression. Real Chrome keyboard/clipboard,
// actual settings activation and synthetic files; no official notes or port.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import sharp from 'sharp'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig,confirmClosed} from './frontend-release-evidence.mjs'

const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-direct-mode-rich-')),notes=path.join(tmp,'notes')
const encode=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const tick=String.fromCharCode(96)
const original='# Title\n\nPASTE_ANCHOR\n\nTAIL_KEEP\n'
const paste='First *literal* and '+tick+'code'+tick+'\nSecond line'
const changed=original.replace('PASTE_ANCHOR',paste),tail='abcdefghijklmnopqrst',appended=changed.replace('TAIL_KEEP','TAIL_KEEP'+tail)
const imageOriginal='alpha\n\n![picture](local.png)\n'
const tocOriginal='# Charlie\n\n## Chapter\n\nBODY\n'
const names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const cases=['wysiwyg','ir','sv','toc','image'],selection=process.argv.slice(2)
const run=cases.filter(c=>!selection.length||selection.includes(c));assert(run.length&&selection.every(c=>cases.includes(c)))
const file=c=>path.join(notes,c+'.md')
await fs.mkdir(notes)
for(const c of run)await fs.writeFile(file(c),encode(c==='image'?imageOriginal:c==='toc'?tocOriginal:original))
await fs.writeFile(path.join(notes,'local.png'),await sharp({create:{width:16,height:16,channels:3,background:'#778899'}}).png().toBuffer())
const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r))
assert(![17680,18680].includes(port))
let svc,browser
const report={results:[],errors:[],external:[],port}
const wait=async(fn,label,ms=10000)=>{const end=Date.now()+ms;let last;do{try{if(await fn())return}catch(e){last=e}await new Promise(r=>setTimeout(r,40))}while(Date.now()<end);throw Error(label+(last?': '+last.message:''))}
try{
 const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual'},ui:{mode:'wysiwyg'}});cfg.save.idleMs=1200
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 for(const c of run){
  const rec={id:c,requests:[]};report.results.push(rec)
  const ctx=await browser.newContext({viewport:{width:1440,height:960},permissions:['clipboard-read','clipboard-write']})
  const p=await ctx.newPage();p.setDefaultTimeout(8500)
  try{
   await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
   await ctx.addInitScript(()=>{if(self===parent){localStorage.setItem('localmd.ui.startup','"blank"');localStorage.setItem('localmd.ui.allowMarkdownConversion','true')}else{window.qaPaste=[];addEventListener('paste',e=>qaPaste.push({trusted:e.isTrusted,text:e.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n')}),true)}})
   p.on('pageerror',e=>report.errors.push(e.message))
   p.on('request',q=>{const u=new URL(q.url());if(q.method()==='PUT'&&(/\/content$/.test(u.pathname)||u.pathname.includes('/drafts/'))){const b=q.postDataJSON();rec.requests.push({path:u.pathname,text:b.text,kind:b.kind??'draft',seq:b.editSeq,requestId:b.requestId})}})
   const b=n=>p.getByRole('button',{name:n,exact:true}),f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const pane=m=>f.locator('.vditor-'+m+'>.vditor-reset:visible'),sv=f.locator('textarea.vditor-sv:visible')
   const mode=async m=>{if(!await f.locator('html[data-mode='+m+']').count())await b(names[m]).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();if(m==='sv')await sv.waitFor();else await pane(m).waitFor()}
   async function policy(trigger){
    await b('设置').click()
    const dlg=p.getByRole('dialog',{name:'设置',exact:true})
    await dlg.getByRole('tab',{name:'编辑与保存',exact:true}).click()
    const direct=dlg.getByRole('radio',{name:'直写模式',exact:true})
    if(!await direct.isChecked()){
     const original=await dlg.elementHandle();assert(original)
     await direct.click()
     const selected=dlg.getByRole('tab',{name:'编辑与保存',exact:true})
     await wait(async()=>await dlg.isVisible()&&(await selected.getAttribute('aria-selected'))==='true'&&await direct.isChecked().catch(()=>false),'direct setting remains open on original category')
     assert(await original.evaluate(e=>e.isConnected),'clean mode switch replaced Settings')
     await original.dispose()
    }
    const choose=dlg.getByRole('radio',{name:trigger==='auto'?/^自动(?:保存)?$/:/^手动(?:保存)?$/})
    if(!await choose.isChecked())await choose.click()
    assert(await choose.isChecked())
    assert(await dlg.isVisible(),'settings unexpectedly closed');await dlg.getByRole('button',{name:'关闭对话框',exact:true}).click();await dlg.waitFor({state:'hidden'})
   }
   await p.goto(svc.ticket());await p.getByRole('combobox',{name:'搜索文件'}).waitFor()
   await p.keyboard.press('Control+k');await p.getByRole('combobox',{name:'搜索文件'}).fill(c+'.md')
   await p.getByRole('option').filter({hasText:c+'.md'}).click()
   await p.waitForFunction(c=>document.title===c,c);await ready()
   await policy(c==='toc'?'auto':'manual')
   // Active document is reopened on the clean migration. Wait for the real editable frame.
   await p.waitForFunction(c=>document.title===c,c);await ready()
   const writes=()=>rec.requests.filter(r=>r.path.endsWith('/content'))
   const ordinary=()=>rec.requests.filter(r=>r.path.includes('/drafts/')&&r.kind!=='recovery')
   const exact=async expected=>{await wait(async()=>Buffer.compare(await fs.readFile(file(c)),encode(expected))===0,'exact original bytes');await wait(async()=>/已写入原文件/.test(await p.locator('button.save-state').innerText()),'committed UI')}
   const keySave=async expected=>{const before=writes().length;const ack=p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content'));await p.keyboard.press('Control+s');const r=await ack;assert.equal(r.status(),200);assert.equal(r.request().postDataJSON().text,expected);await exact(expected);assert.equal(writes().length,before+1)}
   if(c in names){
    await mode(c)
    if(c==='sv'){await sv.click();await sv.evaluate(e=>{const i=e.value.indexOf('PASTE_ANCHOR');e.setSelectionRange(i,i+'PASTE_ANCHOR'.length)});assert.equal(await sv.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),'PASTE_ANCHOR')}
    else{
     const target=pane(c).getByText('PASTE_ANCHOR',{exact:true});await target.click();await p.keyboard.press('Home');await p.keyboard.press('Shift+End')
     assert.equal(await pane(c).evaluate(e=>getSelection().toString()),'PASTE_ANCHOR')
    }
    await p.evaluate(s=>navigator.clipboard.writeText(s),paste);await p.keyboard.press('Control+v')
    const body=()=>c==='sv'?sv.inputValue():pane(c).innerText()
    await wait(async()=>(await body()).includes('Second line'),'paste visible')
    if(c!=='sv'){assert.equal((await pane(c).locator('em').textContent()).replaceAll('\u200b',''),'literal');assert.equal((await pane(c).locator('code').textContent()).replaceAll('\u200b',''),'code')}
    assert.deepEqual(await (c==='sv'?sv:pane(c)).evaluate(()=>window.qaPaste),[{trusted:true,text:paste}])
    await p.waitForTimeout(220);await p.keyboard.press('Control+z');await wait(async()=>(await body()).includes('PASTE_ANCHOR'),'native undo');await p.keyboard.press('Control+y');await wait(async()=>(await body()).includes('Second line'),'native redo')
    await mode('sv');assert.equal(await sv.inputValue(),changed)
    assert.deepEqual(await fs.readFile(file(c)),encode(original));assert.equal(writes().length,0);assert.equal(ordinary().length,0)
    await mode(c);await (c==='sv'?sv:pane(c)).focus()
    await keySave(changed)
    await policy('auto');await mode(c)
    if(c==='sv'){await sv.click();await sv.evaluate(e=>{const i=e.value.indexOf('TAIL_KEEP')+'TAIL_KEEP'.length;e.setSelectionRange(i,i)})}
    else {await pane(c).getByText('TAIL_KEEP',{exact:true}).click();await p.keyboard.press('End')}
    const at=writes().length,t=Date.now();await p.keyboard.type(tail,{delay:15})
    await exact(appended);rec.autoMs=Date.now()-t;assert.equal(writes().length,at+1);assert.equal(writes().at(-1).text,appended)
    await p.keyboard.press('Control+z');await exact(changed);assert.equal(writes().length,at+2)
    await p.keyboard.press('Control+y');await exact(appended);assert.equal(writes().length,at+3)
    await mode('sv');assert.equal(await sv.inputValue(),appended);assert.equal(ordinary().length,0)
   }else if(c==='toc'){
    await mode('sv');await b('设置').click();await p.getByRole('dialog',{name:'设置',exact:true}).getByRole('tab',{name:'工作区',exact:true}).click()
    await b('生成或更新目录').click()
    await wait(async()=>(await sv.inputValue()).includes('<!-- localmd:toc:start -->'),'host TOC result')
    const next=await sv.inputValue();assert(next.includes('[Chapter](#chapter)')&&next.includes('BODY'))
    await p.waitForTimeout(1450);assert.equal(writes().length,0,'TOC remains paused for review');assert.deepEqual(await fs.readFile(file(c)),encode(tocOriginal))
    await sv.focus();await keySave(next);assert.equal(ordinary().length,0)
   }else{
    await mode('wysiwyg')
    const wys=pane('wysiwyg'),img=wys.locator('img[data-lmd-src]').first()
    await b('更多').click();await p.getByRole('menuitem',{name:'文档图片',exact:true}).click();await b('改用集中副本').click();await b('应用到编辑区').click()
    await p.locator('dialog[open]').waitFor({state:'hidden'})
    await wys.locator('img[data-lmd-src*="images/"]').first().waitFor()
    const managed=await img.getAttribute('data-lmd-src');assert.notEqual(managed,'local.png')
    await wys.getByText('alpha',{exact:true}).click();await p.keyboard.press('Control+z');await wys.locator('img[data-lmd-src="local.png"]').waitFor()
    await p.keyboard.press('Control+y');await wys.locator('img[data-lmd-src='+JSON.stringify(managed)+']').waitFor()
    await mode('sv');const next=await sv.inputValue();assert(next.includes(managed)&&!next.includes('](local.png)'));assert.equal(writes().length,0)
    await sv.focus();await keySave(next);assert.equal(ordinary().length,0)
   }
   assert.equal(ordinary().length,0)
   rec.ok=true
  }catch(e){rec.error=e.stack;try{rec.last=await p.locator('body').innerText()}catch{}}
  finally{await ctx.close()}
  console.log(JSON.stringify(rec))
 }
}finally{
 report.cleanup=await confirmClosed(undefined,browser,svc,port);report.fixture=tmp
 await fs.writeFile(path.join(tmp,'report.json'),JSON.stringify(report,null,2))
 console.log('Fixture',tmp,'Cleanup',report.cleanup)
}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert(report.results.every(x=>x.ok))
