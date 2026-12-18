// Destructive table edits must not reserialize unrelated blocks. No real notes or service.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createHash } from 'node:crypto'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp,mkdir,writeFile,readFile,rm,utimes } from 'node:fs/promises'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'
const root=process.cwd(),temp=await mkdtemp(path.join(os.tmpdir(),'LocalMD-table-fidelity-')),notes=path.join(temp,'notes')
const hash=b=>createHash('sha256').update(b).digest('hex')
const ticks=String.fromCharCode(96).repeat(3)
const left='|X|Y|\n|---|---|\n|1|2|',other='| Name | v |\n| :--- | ---: |\n| β | 🟢 |'
const aligned='| X | Y |\n| - | - |\n| 1 | 2 |'
const canonical='| X | Y |\n| --- | --- |\n| 1 | 2 |'
const scenarios=[
  ['distinct',other,''],
  ['literal',other,ticks+'text\n'+aligned+'\n'+ticks+'\n\n'],
  ['equal',canonical,''],
  ['move',other,''],['insert',other,''],['edit',other,''],['undo',other,''],
  ['ambiguous',canonical,''],
  ['longFence',other,ticks+'`text\n'+ticks+'\n'+aligned+'\n'+ticks+'`\n\n'],
  ['ir',other,ticks+'text\n'+aligned+'\n'+ticks+'\n\n'],
  ['tilde',other,'~~~text\n'+aligned+'\n~~~\n\n'],
]
const cases=scenarios.map(([id,right,between])=>{
  const before='# Test '+id+'\n\nFirst table.\n\n'+left+'\n\nBetween blocks.\n\n'+between+'Last table.\n\n'+right+'\n\nEnd.\n'
  if(id==='ambiguous'){
    const wrap=t=>'Repeated left.\n\n'+t+'\n\nRepeated right.'
    const header='# Test ambiguous\n\n';return {id,before:header+wrap(left)+'\n\n'+wrap(right)+'\n',after:header+'Repeated left.\n\nRepeated right.\n\n'+wrap(aligned)+'\n',file:path.join(notes,id+'.md')}
  }
  return {id,before,after:before.replace(left+'\n\n',''),file:path.join(notes,id+'.md')}
})
const bytes=s=>Buffer.from('\uFEFF'+s.replaceAll('\n','\r\n'))
const config=loadConfig(path.join(root,'localmd.example.yaml'))
config.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(config.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')})
config.save.mode='manual';config.ui.mode='wysiwyg'
const screenshots=process.env.LOCALMD_TABLE_SHOTS?path.resolve(process.env.LOCALMD_TABLE_SHOTS):undefined
let svc,browser
try{
  await mkdir(notes);if(screenshots)await mkdir(screenshots,{recursive:true})
  for(const [i,c] of cases.entries()){await writeFile(c.file,bytes(c.before));const ts=new Date(1700000000000-i*1000);await utimes(c.file,ts,ts)}
  config.server.port=await new Promise((ok,fail)=>{const n=net.createServer();n.once('error',fail);n.listen(0,'127.0.0.1',()=>{const port=n.address().port;n.close(()=>ok(port))})})
  if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  svc=await createServer(config);await svc.app.listen({host:'127.0.0.1',port:config.server.port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const ctx=await browser.newContext({viewport:{width:1280,height:800}})
  const errors=[],external=[]
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{external.push(r.request().url());return r.abort()})
  const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(18000)
  await p.goto(svc.ticket());const f=p.frameLocator('iframe.lmd-editor')
  const open=async c=>{await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md');await p.getByRole('option').filter({hasText:c.id+'.md'}).first().click()}
  let failures=[]
  for(const [i,c] of cases.entries()){
    if(i)await open(c)
    const pane=f.locator('.vditor-wysiwyg > .vditor-reset:visible')
    await pane.locator('h1').filter({hasText:'Test '+c.id}).waitFor()
    await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    if(c.id==='tilde'||c.id==='ir'){
      if(c.id==='tilde'){
        assert.ok(await f.locator('#guard').isVisible(),'rich conversion of tilde fences must be opt-in')
        await p.getByRole('button',{name:'分屏预览',exact:true}).click();const sv=f.locator('textarea.vditor-sv:visible');await sv.waitFor()
        assert.equal(await sv.inputValue(),c.before);await sv.fill(c.after)
      }else{
        await p.getByRole('button',{name:'即时渲染',exact:true}).click();const ir=f.locator('.vditor-ir > .vditor-reset:visible');await ir.waitFor()
        assert.equal(await f.locator('#guard').isVisible(),false)
        const tail=ir.locator('p').filter({hasText:'End.'}).last();await tail.click();await p.keyboard.press('End');await p.keyboard.insertText(' IR');c.after=c.before.replace('End.','End. IR')
      }
      const saved=p.waitForResponse(r=>r.url().endsWith('/content')&&r.request().method()==='PUT'&&r.ok());await p.keyboard.press('Control+s');await saved
      const actual=await readFile(c.file);assert.ok(actual.equals(bytes(c.after)),c.id+': exact bytes');console.log('PASS',c.id,hash(actual));
      await p.getByRole('button',{name:'所见即所得',exact:true}).click();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();continue
    }
    assert.equal(await f.locator('#guard').isVisible(),false,'guard for '+c.id+': '+(await f.locator('#guard pre').allTextContents()).join(' '))
    if(c.id==='ambiguous'){
      // Deliberately model the third-party editor replacing both equivalent DOM nodes;
      // the edit, guard, acceptance, save and byte verification are real UI operations.
      await pane.locator('table').evaluateAll(ts=>ts.forEach(t=>t.replaceWith(t.cloneNode(true))))
      await pane.locator('table td').first().click();await f.locator('.vditor-panel--none:visible [data-type=remove]').click()
      await f.locator('#guard:visible').waitFor();assert.match(await f.locator('#guard summary').textContent(),/无法准确匹配/)
      if(screenshots){await f.locator('#guard summary').click();await p.screenshot({path:path.join(screenshots,'table-ambiguity-guard.png')})}
      assert.ok((await readFile(c.file)).equals(bytes(c.before)),'ambiguous edit was written without consent')
      await f.locator('#guard button').click();await pane.getByText('Repeated right.',{exact:true}).last().click()
      const save=p.waitForResponse(r=>r.url().endsWith('/content')&&r.request().method()==='PUT'&&r.ok());await p.keyboard.press('Control+s');await save
      assert.ok((await readFile(c.file)).equals(bytes(c.after)), 'explicit opt-in stored unexpected bytes');console.log('PASS',c.id,hash(bytes(c.after)));continue
    }
    let expect=c.after
    if(c.id==='insert'){
      const anchor=pane.getByText('First table.',{exact:true});await anchor.click();await p.keyboard.press('End')
      const more=f.getByRole('button',{name:'更多格式'});if(await more.isVisible())await more.click()
      await f.locator('.vditor-toolbar [data-type=table]').click()
      assert.equal(await pane.locator('table').count(),3)
    }else if(c.id==='edit'){
      const cell=pane.locator('table td').first()
      await cell.click();await p.keyboard.press('End');await p.keyboard.insertText('!');expect=''
    }else{
      await pane.locator('table td').first().click()
      const panel=f.locator('.vditor-panel--none:visible')
      if(c.id==='move'){
        await panel.locator('[data-type=down]').click();expect=c.before.replace(left+'\n\nBetween blocks.','Between blocks.\n\n'+left)
        assert.equal(await pane.locator('table').count(),2)
      }else{
        await panel.locator('[data-type=remove]').click();assert.equal(await pane.locator('table').count(),1)
        if(c.id==='undo'){
          await p.waitForTimeout(220);await pane.getByText('End.',{exact:true}).click();await p.keyboard.press('Control+z')
          await pane.locator('table').nth(1).waitFor();expect=c.before
        }
      }
    }
    await pane.getByText('End.',{exact:true}).click()
    if(c.id==='undo'){// Undo restores clean state, so Ctrl+S need not issue a PUT. Make a distinct edit.
      const t=pane.getByText('End.',{exact:true});await t.click();await p.keyboard.press('End');await p.keyboard.insertText(' verified');expect=expect.replace('End.','End. verified')
    }
    const save=p.waitForResponse(r=>r.url().endsWith('/content')&&r.request().method()==='PUT'&&r.ok())
    await p.keyboard.press('Control+s');await save
    const actual=await readFile(c.file)
    if(c.id==='insert'||c.id==='edit'){
      const text=actual.toString('utf8').replaceAll('\r\n','\n').slice(1)
      assert.ok(text.endsWith('Last table.\n\n'+other+'\n\nEnd.\n'),c.id+': untouched table not byte stable')
      assert.ok(c.id==='edit'?text.includes('1!'):text.includes(left),c.id+': intended edit/untouched table missing')
      console.log('PASS',c.id,hash(actual));continue
    }
    if(!actual.equals(bytes(expect))){
      const a=actual.toString('utf8').replaceAll('\r\n','\n').slice(1)
      let index=0;while(index<a.length&&a[index]===expect[index])index++
      failures.push({id:c.id,index,want:expect.slice(index,index+90),actual:a.slice(index,index+90)})
    }
    else console.log('PASS',c.id,hash(actual))
  }
  assert.deepEqual(failures,[],'editing one table changed other bytes');assert.deepEqual(errors,[]);assert.deepEqual(external,[])
}finally{
  await browser?.close();await svc?.close();process.chdir(root)
  assert.equal(path.dirname(path.resolve(temp)),path.resolve(os.tmpdir()));assert.ok(path.basename(temp).startsWith('LocalMD-table-fidelity-'))
  await rm(temp,{recursive:true,force:true,maxRetries:4})
}
