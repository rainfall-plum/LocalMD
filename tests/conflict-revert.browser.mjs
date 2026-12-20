// Cross-platform UI regression. Use a temporary folder, a local service and the real sandboxed editor.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'

const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-conflict-revert-'))
const notes=path.join(tmp,'notes'), file=path.join(notes,'工作.md')
const base='# 原始文件\n', mine=base+'本地还没有保存。\n', external='# 外部版本\n'
const buttons=(p,n)=>p.getByRole('button',{name:n,exact:true})
let service,browser
try{
  await mkdir(notes);await writeFile(file,base)
  const cfg=parse(await readFile('localmd.example.yaml','utf8'))
  cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  Object.assign(cfg.scan,{settleMs:80,openCheckSeconds:1})
  cfg.ui.mode='sv';cfg.plantuml.enabled=false
  cfg.server.port=await new Promise((ok,fail)=>{const sock=net.createServer().once('error',fail).listen(0,'127.0.0.1',()=>{const p=sock.address().port;sock.close(()=>ok(p))})})
  service=await createServer(cfg);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
  const ctx=await browser.newContext({viewport:{width:1280,height:800}})
  const p=await ctx.newPage();p.setDefaultTimeout(5500);await p.goto(service.ticket())
  const ed=p.frameLocator('iframe').locator('textarea.vditor-sv:visible')
  const errors=[];p.on('pageerror',e=>errors.push(e.message))
  const field=p.getByRole('textbox',{name:'合并结果'})
  const reviewed=buttons(p,'已核对最新磁盘版')
  async function begin(local,changed,merged){
    await ed.fill(local)
    await writeFile(file,changed);await buttons(p,'查看差异').click()
    await buttons(p,'手动合并').click();await field.fill(merged)
  }
  async function diskChangesDuringMerge(value,merged){
    await writeFile(file,value);await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await reviewed.waitFor()
    assert.equal(await field.inputValue(),merged,'merge buffer survives the disk change')
    assert.equal(await buttons(p,'保存合并结果').isEnabled(),false,'new disk state requires explicit review')
    assert.equal(await readFile(file,'utf8'),value,'no write before confirmation')
  }
  const merged=mine+'手动合并的说明。\n'
  await begin(mine,external,merged)
  await diskChangesDuringMerge(base,merged)
  await reviewed.click();await buttons(p,'保存合并结果').click()
  await p.waitForFunction(()=>!document.querySelector('dialog[open]'))
  await p.waitForFunction(()=>document.querySelector('.save-state')?.title.includes('已写入原文件'))
  assert.equal(await readFile(file,'utf8'),merged)
  console.log('PASS external reversion: retained manual text, required review, explicit save committed exact bytes')

  const mine2=merged+'第二次修改。\n', unsavedMerge=mine2+'不应自动写入的合并文字。\n'
  await begin(mine2,external+'2\n',unsavedMerge)
  await diskChangesDuringMerge(mine2,unsavedMerge)
  await field.press('Escape');await buttons(p,'继续合并').click()
  assert.equal(await field.inputValue(),unsavedMerge)
  await field.press('Escape');await buttons(p,'放弃这次合并').click()
  await p.waitForFunction(()=>!document.querySelector('dialog[open]')&&!document.querySelector('.banner.warn'))
  assert.equal(await ed.inputValue(),mine2);assert.equal(await readFile(file,'utf8'),mine2)
  await p.keyboard.press('Control+k')
  assert.equal(await p.getByRole('combobox',{name:'搜索文件'}).evaluate(el=>el===document.activeElement),true)
  console.log('PASS external convergence: cancel protects text, deliberate discard reconciles, Ctrl+K works, disk unchanged')

  // A closed review must not keep an artificial conflict around.
  await p.keyboard.press('Escape')
  await ed.fill(mine2+'继续本地编辑。\n')
  await writeFile(file,external);await buttons(p,'查看差异').waitFor()
  await writeFile(file,mine2);await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await buttons(p,'查看差异').waitFor({state:'hidden'})
  assert.equal(await ed.isEditable(),true);assert.equal(await readFile(file,'utf8'),mine2)
  assert.deepEqual(errors,[])
  console.log('PASS disk reversion without open review resolves automatically; no source write or browser error')
}finally{
  await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true})
}
