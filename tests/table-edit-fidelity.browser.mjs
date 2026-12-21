// Destructive table edits must not reserialize unrelated blocks. No real notes or service.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createHash } from 'node:crypto'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp,mkdir,writeFile,readFile,rm,utimes } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
const build=path.resolve(process.env.LOCALMD_STAGED_ROOT || process.cwd())
const {loadConfig}=await import(pathToFileURL(path.join(build,'dist/server/config.js')))
const {createServer}=await import(pathToFileURL(path.join(build,'dist/server/server.js')))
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
  ['ambiguous',canonical,''], ['rowMove',other,''],
  ['longFence',other,ticks+'`text\n'+ticks+'\n'+aligned+'\n'+ticks+'`\n\n'],
  ['ir',other,ticks+'text\n'+aligned+'\n'+ticks+'\n\n'],
  ['tilde',other,'~~~text\n'+aligned+'\n~~~\n\n'],
]
const cases=scenarios.filter(([id])=>!process.argv[2] || process.argv[2]===id).map(([id,right,between])=>{
  const before='# Test '+id+'\n\nFirst table.\n\n'+left+'\n\nBetween blocks.\n\n'+between+'Last table.\n\n'+right+'\n\nEnd.\n'
  if(id==='rowMove'){
    const head='|Key|Value|\n|:---|---:|', a='| A | `left` |',b='| B | [link](#note) |',d='| C | escaped \\| pipe |'
    const table=[head,a,b,d].join('\n'),swapped=[head,b,a,d].join('\n')
    return {id,before:before.replace(left,table),after:before.replace(left,swapped),file:path.join(notes,id+'.md')}
  }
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
    if(c.id==='rowMove'){
      const table=pane.locator('table').first(), panel=f.locator('.vditor-panel--none:visible')
      const data=table.locator('tbody tr'),names=()=>data.locator('td:first-child').allTextContents()
      // Vditor reuses the same menu when the caret changes rows. Its accessible
      // name alone can match a previous row until selectionchange's animation
      // frame updates the controls. Meet the exact bound state, then verify the
      // selected cell independently so a stale hidden/disabled menu cannot pass.
      const cell=i=>data.nth(i).locator('td').first()
      const onCell=i=>cell(i).evaluate(el=>el.contains(getSelection()?.focusNode))
      await cell(0).click()
      await panel.getByRole('button',{name:'下移当前行',exact:true,disabled:false}).waitFor()
      await panel.getByRole('button',{name:'上移当前行',exact:true,disabled:true}).waitFor()
      assert.ok(await onCell(0),'caret belongs to the first data row')
      assert.equal(await panel.locator('[data-type=up]:enabled').count(),0,'cannot cross table header')
      await cell(2).click()
      await panel.getByRole('button',{name:'上移当前行',exact:true,disabled:false}).waitFor()
      await panel.getByRole('button',{name:'下移当前行',exact:true,disabled:true}).waitFor()
      assert.ok(await onCell(2),'caret belongs to the last data row')
      assert.equal(await panel.locator('[data-type=down]:enabled').count(),0,'cannot leave table body')
      await cell(1).click()
      await panel.getByRole('button',{name:'下移当前行',exact:true,disabled:false}).waitFor()
      assert.ok(await onCell(1),'caret belongs to the middle data row')
      await panel.getByRole('button',{name:'上移当前行',exact:true,disabled:false}).click()
      await table.getByRole('cell',{name:'B',exact:true}).evaluate(e=>{if(!e.contains(getSelection()?.focusNode))throw Error('caret not restored to moved row')})
      assert.deepEqual(await names(),['B','A','C'])
      assert.equal(await table.locator('th').nth(1).getAttribute('align'),'right')
      assert.equal(await data.nth(0).locator('a').getAttribute('href'),'#note')
      assert.equal((await data.nth(1).locator('code').innerText()).replace(/\u200b/g,''),'left')
      assert.match(await data.nth(2).innerText(),/escaped \| pipe/)
      await p.waitForTimeout(230)
      await p.keyboard.press('Control+z')
      await table.locator('tbody>tr:first-child>td:first-child').filter({hasText:'A'}).waitFor()
      assert.deepEqual(await names(),['A','B','C'])
      await p.keyboard.press('Control+y')
      await table.locator('tbody>tr:first-child>td:first-child').filter({hasText:'B'}).waitFor()
      assert.deepEqual(await names(),['B','A','C'])
      const save=p.waitForResponse(r=>r.url().endsWith('/content')&&r.request().method()==='PUT'&&r.ok());await p.keyboard.press('Control+s');await save
      const actual=await readFile(c.file)
      assert.equal(actual.toString('utf8'),bytes(c.after).toString('utf8'),'row move must preserve other bytes and formatting')
      await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
      await table.locator('tbody>tr:first-child>td:first-child').filter({hasText:'B'}).waitFor()
      console.log('PASS',c.id,hash(actual));continue
    }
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
      await pane.locator(c.id==='move'?'table th':'table td').first().click()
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
