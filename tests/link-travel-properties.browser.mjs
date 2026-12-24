// Real owner application: continuous local-link navigation and link editing.
// Fixture only. Close all created pages/loopback service, and block external requests.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { readFile,writeFile,mkdir,mkdtemp,rm,realpath,stat,utimes } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import net from 'node:net'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
const base=path.resolve(process.env.LOCALMD_STAGED_ROOT||process.cwd())
process.chdir(base)
const [{loadConfig},{createServer}]=await Promise.all(['config','server'].map(n=>import(pathToFileURL(path.join(base,'dist/server',n+'.js')))))
const tempRoot=await realpath(os.tmpdir()),tmp=await mkdtemp(path.join(tempRoot,'LocalMD-R06-links-')),notes=path.join(tmp,'notes'),out=process.env.LOCALMD_R06_EVIDENCE
const q=String.fromCharCode(96),fence=q.repeat(3),name='同名 #2.md',enc=encodeURIComponent(name)
const pad=label=>Array.from({length:115},(_,i)=>label+' '+String(i).padStart(3,'0')+'：这段文字只供长文档定位，不应受到链接编辑影响。').join('\n\n')
const source=['# SOURCE HOME',
 '[Go duplicate](#duplicate-1)','[Go custom](#source-id)','[Missing heading](#missing-heading)','[Go left](left/'+enc+'#left-mark)','[Go right](right/'+enc+'#right-mark)','[Missing document](missing-file.md#missing)',
 q+'[Go left](left/'+enc+'#left-mark)'+q,
 fence+'text\n[Go right](right/'+enc+'#right-mark)\n'+fence,pad('SOURCE INTRO'),'## Duplicate','FIRST DUPLICATE SOURCE',pad('BETWEEN DUPLICATES'),'## Duplicate','SECOND DUPLICATE SOURCE',pad('AFTER DUPLICATES'),'## Source destination {source-id}','SOURCE END DESTINATION',
 ].join('\n\n')+'\n'
const left=['# LEFT TARGET','LEFT ONLY SIGNATURE',pad('LEFT'), '## Exact left destination {left-mark}','LEFT ANCHOR PAYLOAD','[Chain right](../right/'+enc+'#right-mark)','[Home from left](../Start.md#source-id)',pad('LEFT AFTER')].join('\n\n')+'\n'
const right=['# RIGHT TARGET','RIGHT ONLY SIGNATURE',pad('RIGHT'),'## Exact right destination {right-mark}','RIGHT ANCHOR PAYLOAD','[Chain home](../Start.md#source-id)','[Chain left](../left/'+enc+'#left-mark)',pad('RIGHT AFTER')].join('\n\n')+'\n'
const oldLink='[EDIT LINK](left/'+enc+'#left-mark "Old explanation")'
const newLink='[CHANGED LINK](right/'+enc+'#right-mark "New explanation")'
const edit=['# PROPERTY EDIT','Editable: '+oldLink+'.',q+oldLink+q,fence+'text\n'+oldLink+'\n'+fence,pad('EDIT'), '## End','EDIT TERMINAL'].join('\n\n')+'\n'
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),hash=b=>createHash('sha256').update(b).digest('hex')
const fixtures=[['Start.md',source],['left/'+name,left],['right/'+name,right],['Edit.md',edit]]
const snapshots=new Map(),errors=[],external=[],passed=[],writes=[]
let browser,svc,ctx,port
try{
 const cfg=loadConfig(path.join(base,'localmd.example.yaml'));cfg.roots=[{id:'fixture',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'disabled.yaml');cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 await mkdir(path.join(notes,'left'),{recursive:true});await mkdir(path.join(notes,'right'),{recursive:true})
 if(out)await mkdir(out,{recursive:true})
 for(const [i,[relative,body]]of fixtures.entries()){const f=path.join(notes,relative),data=bytes(body);await writeFile(f,data);const ts=new Date(1700000000000-i*1000);await utimes(f,ts,ts);snapshots.set(relative,{data,time:(await stat(f,{bigint:true})).mtimeNs})}
 port=await new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>resolve(n))})})
 assert.notEqual(port,17680);cfg.server.port=port
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
 ctx=await browser.newContext({viewport:{width:1440,height:900}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{external.push(r.request().url());return r.abort()})
 const p=await ctx.newPage(),fr=p.frameLocator('iframe.lmd-editor'), html=fr.locator('html')
 p.setDefaultTimeout(8500);p.on('pageerror',e=>errors.push(e.message));p.on('response',r=>{if(r.request().method()==='PUT'&&r.url().endsWith('/content'))writes.push({status:r.status(),url:new URL(r.url()).pathname})})
 const b=n=>p.getByRole('button',{name:n,exact:true}), ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const dialog=()=>p.getByRole('dialog')
 const id=()=>new URL(p.url()).searchParams.get('doc')
 const settled=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
 const records=Object.create(null)
 const modeMap={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
 const pane=(mode,reading=false)=>fr.locator(reading||mode==='sv'?'.vditor-preview > .vditor-reset:visible':mode==='ir'?'.vditor-ir > .vditor-reset:visible':'.vditor-wysiwyg > .vditor-reset:visible')
 const point=(el)=>el.evaluate(h=>{const c=h.closest('.vditor-content'),r=h.getBoundingClientRect(),v=c.getBoundingClientRect();return {top:r.top,bottom:r.bottom,viewTop:v.top,viewBottom:Math.min(v.bottom,innerHeight),scroll:c.scrollTop,inside:r.height>0&&r.top>=v.top-2&&r.bottom<=Math.min(v.bottom,innerHeight)+2}})
 const inside=async(el)=>{await el.waitFor({state:'attached'});let result;for(let i=0;i<40;i++){result=await point(el);if(result.inside)return result;await p.waitForTimeout(70)}throw Error('correct heading outside viewport '+JSON.stringify(result))}
 const open=async(file)=>{await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(file);await p.getByRole('option').filter({hasText:file}).first().click();await ready()}
 const mode=async(m)=>{await b(modeMap[m]).click();await fr.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
 const readMode=async(on)=>{if(on){await b('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await fr.locator('html[data-reading=yes]').waitFor({state:'attached'})}else{await b('退出阅读模式').click();await fr.locator('html[data-reading=yes]').waitFor({state:'detached'})}await ready()}
 const link=(label,m,reading=false)=>m==='ir'&&!reading?pane(m).locator('.vditor-ir__link').filter({hasText:label}).first():pane(m,reading).getByRole('link',{name:label,exact:true})
 const follow=async(label,m,reading=false)=>{await link(label,m,reading).click({modifiers:reading||m==='sv'?[]:['Control']});await ready()}
 const head=(m,reading,label)=>m==='ir'&&!reading?pane(m,reading).locator('h1,h2,h3,h4,h5,h6').filter({hasText:label}):pane(m,reading).getByRole('heading',{name:label,exact:true})
 const mark=async(label,result)=>{passed.push({label,result});if(out)await p.screenshot({path:path.join(out,String(passed.length).padStart(2,'0')+'.png'),animations:'disabled'})}
 const verifyDoc=async(key,label,m,reading=false)=>{await fr.locator('html[data-mode='+m+']').waitFor({state:'attached'});await head(m,reading,label).waitFor({state:'attached'});await ready();const current=id();assert.ok(current);if(records[key])assert.equal(current,records[key]);else records[key]=current;return current}
 const notice=async(pattern)=>{for(let i=0;i<60;i++){if(await p.getByText(pattern).first().isVisible()||await fr.getByText(pattern).first().isVisible())return;await p.waitForTimeout(50)}throw Error('missing notification '+pattern)}
 const verifyContents=async(changed=false)=>{for(const [file,prior]of snapshots){const actual=await readFile(path.join(notes,file));if(file==='Edit.md'&&changed)assert.ok(actual.equals(bytes(edit.replace(oldLink,newLink))),'property changes must affect the one true link only');else{assert.ok(actual.equals(prior.data),file+' bytes changed');assert.equal((await stat(path.join(notes,file),{bigint:true})).mtimeNs,prior.time,file+' mtime changed')}}}
 try{
  await p.goto(svc.ticket());await ready();await open('Start.md')
  await verifyDoc('source','SOURCE HOME','wysiwyg')
  await link('Go left','wysiwyg').click();await settled()
  assert.equal(id(),records.source);await p.keyboard.press('Escape');await mark('ordinary click edits the link, does not navigate',id())
  await follow('Go duplicate','wysiwyg');const dup=pane('wysiwyg').getByRole('heading',{name:'Duplicate',exact:true})
  assert.equal(await dup.count(),2);assert.equal((await point(dup.first())).inside,false);await mark('repeated heading resolves second occurrence',await inside(dup.nth(1)))
  await follow('Go custom','wysiwyg');await mark('local custom anchor lands in long source',await inside(head('wysiwyg',false,'Source destination')))
  await follow('Missing heading','wysiwyg');await notice(/未找到.*标题/);assert.equal(id(),records.source)
  await follow('Missing document','wysiwyg');await notice(/链接对应的文档不在当前文库/);assert.equal(id(),records.source)
  await mark('missing heading and missing file preserve current source and selection scope',id())
  await follow('Go left','wysiwyg');await verifyDoc('left','LEFT TARGET','wysiwyg')
  assert.notEqual(records.left,records.source);await mark('encoded #/space/Chinese same-name left destination',await inside(head('wysiwyg',false,'Exact left destination')))
  await mode('ir');await follow('Chain right','ir');await verifyDoc('right','RIGHT TARGET','wysiwyg')
  assert.notEqual(records.right,records.left);await mark('cross-folder same filename resolves correct document',await inside(head('wysiwyg',false,'Exact right destination')))
  await mode('sv');await follow('Chain home','sv');await verifyDoc('source','SOURCE HOME','wysiwyg')
  await inside(head('wysiwyg',false,'Source destination'));await mark('three distinct document IDs remembered after 3-hop cycle',records)
  // Each target has its own memorized editing mode. Reading mode must wait
  // for the target preview, never apply an old anchor to the previous page.
  await readMode(true);await follow('Go left','wysiwyg',true);await verifyDoc('left','LEFT TARGET','ir',true)
  await mark('reading chain: memorized IR target uses preview and valid anchor',await inside(head('ir',true,'Exact left destination')))
  await follow('Chain right','ir',true);await verifyDoc('right','RIGHT TARGET','sv',true)
  await mark('reading chain: memorized split target uses one preview',await inside(head('sv',true,'Exact right destination')))
  await follow('Chain home','sv',true);await verifyDoc('source','SOURCE HOME','wysiwyg',true)
  await mark('reading chain: returns to exact source custom anchor',await inside(head('wysiwyg',true,'Source destination')))
  await readMode(false)
  const travel=async(direction,key,label,m)=>{await b('设置').click();await dialog().getByRole('tab',{name:'工作区',exact:true}).click();const control=dialog().getByRole('button',{name:direction,exact:true});await control.waitFor();assert.ok(await control.isEnabled());await control.click();await verifyDoc(key,label,m)}
  await travel('后退','right','RIGHT TARGET','sv');await travel('后退','left','LEFT TARGET','ir');await mark('two app history back steps distinguish equal filenames',id())
  await travel('前进','right','RIGHT TARGET','sv');await travel('前进','source','SOURCE HOME','wysiwyg');await mark('two app history forward steps restore correct document IDs',id())
  assert.deepEqual(writes,[]);await verifyContents()
  // Select search result mode in the real UI and verify exact matched text.
  // Same-name files remain distinguished by their saved document ID.
  const fromSearch=async(term,key,title,m)=>{
    await p.keyboard.press('Control+Shift+f')
    const search=p.getByRole('dialog',{name:'全文搜索',exact:true}),input=search.getByRole('textbox',{name:'搜索正文',exact:true})
    await search.waitFor()
    const resultMode=search.getByRole('group',{name:'打开结果模式',exact:true}).getByRole('button',{name:modeMap[m],exact:true})
    await resultMode.click();assert.equal(await resultMode.getAttribute('aria-pressed'),'true')
    await input.fill(term)
    const hit=search.locator('[data-hit]').filter({hasText:term})
    await hit.waitFor();await hit.click()
    await search.waitFor({state:'hidden'});await verifyDoc(key,title,m)
    let actual=''
    for(let i=0;i<90;i++){
      actual=await (m==='sv'?fr.locator('textarea.vditor-sv:visible'):pane(m)).evaluate(e=>e instanceof HTMLTextAreaElement?e.value.slice(e.selectionStart,e.selectionEnd):getSelection()?.toString()??'')
      if(actual===term)break
      await p.waitForTimeout(40)
    }
    assert.equal(actual,term,'native selection matches the search result')
    await mark('search result explicitly opens '+m+' and selects exact matched text',{id:id(),term})
  }
  await fromSearch('LEFT ANCHOR PAYLOAD','left','LEFT TARGET','wysiwyg')
  await follow('Chain right','wysiwyg');await verifyDoc('right','RIGHT TARGET','sv');await inside(head('sv',false,'Exact right destination'))
  await fromSearch('RIGHT ANCHOR PAYLOAD','right','RIGHT TARGET','sv')
  await follow('Chain left','sv');await verifyDoc('left','LEFT TARGET','wysiwyg');await inside(head('wysiwyg',false,'Exact left destination'))
  await fromSearch('PROPERTY EDIT','edit','PROPERTY EDIT','ir')
  await mark('search-linked navigation preserves deliberate target mode and exact same-name path',records)
  // Open property editor on the true rendered link, not the identical example
  // in inline or fenced code. All three fields use actual accessible controls.
  await verifyDoc('edit','PROPERTY EDIT','ir')
  const group=fr.getByRole('group',{name:'链接属性',exact:true})
  await mode('ir');await link('EDIT LINK','ir').click();await settled();assert.equal(id(),records.edit)
  assert.equal(await group.isVisible(),false,'IR has no WYS link-property panel')
  await mode('wysiwyg')
  const openGroup=async name=>{
    const target=link(name,'wysiwyg')
    for(let i=0;i<3;i++){
      if(await group.isVisible())return
      await target.scrollIntoViewIfNeeded()
      const bounds=await target.boundingBox();assert.ok(bounds&&bounds.width>0&&bounds.height>0)
      const x=Math.max(1,Math.min(bounds.width-1,bounds.width*(i===0?.5:i===1?.25:.75))), y=Math.max(1,Math.min(bounds.height-1,bounds.height*.5))
      await target.click({position:{x,y}});await p.waitForTimeout(340)
      if(await group.isVisible())return
      await p.keyboard.press('ArrowRight');await p.waitForTimeout(340)
    }await group.waitFor()
  }
  const escapeField=async name=>{
    await p.keyboard.press('Escape');await group.waitFor({state:'hidden'});await p.waitForTimeout(340)
    assert.equal(await group.isVisible(),false,'debounced selection must not reopen a dismissed property panel')
    assert.ok(await pane('wysiwyg').evaluate(el=>el===document.activeElement),'Esc returns focus to the editor')
    assert.ok(await link(name,'wysiwyg').evaluate(el=>el.contains(getSelection()?.focusNode)),'Esc retains caret at the edited link')
    assert.equal(id(),records.edit)
  }
  // Host settings focus must dismiss link properties; adjusting width cannot
  // remount the editor or leave an invisible overlay after an outside click.
  await openGroup('EDIT LINK')
  const originalFrame=await p.locator('iframe.lmd-editor').elementHandle()
  await b('设置').click();await dialog().getByRole('tab',{name:'编辑区宽度',exact:true}).click()
  await group.waitFor({state:'hidden'})
  const width=dialog().getByRole('slider',{name:'正文宽度',exact:true}),alpha=dialog().getByRole('slider',{name:'设置背景透明度',exact:true})
  await width.focus();await width.press('Home');await alpha.focus();await alpha.press('End')
  for(let i=0;i<30&&!(await html.evaluate(el=>el.style.getPropertyValue('--body-max'))).includes('40%');i++)await p.waitForTimeout(40)
  assert.ok((await html.evaluate(el=>el.style.getPropertyValue('--body-max'))).includes('40%'))
  const box=await dialog().boundingBox();assert.ok(box&&box.x>3&&box.y>3)
  await p.mouse.click(box.x-3,box.y-3);await dialog().waitFor({state:'hidden'})
  assert.ok(await originalFrame.evaluate(e=>e.isConnected&&e===document.querySelector('iframe.lmd-editor')))
  await p.setViewportSize({width:1024,height:768})
  await openGroup('EDIT LINK')
  const panelRect=await group.evaluate(g=>{const r=g.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:innerWidth,height:innerHeight}})
  assert.ok(panelRect.x>=0&&panelRect.y>=0&&panelRect.right<=panelRect.width+1&&panelRect.bottom<=panelRect.height+1,JSON.stringify(panelRect))
  await pane('wysiwyg').getByText(/EDIT 005：/).click();await group.waitFor({state:'hidden'})
  await mark('width preview and outside dismiss do not remount document; narrower contextual panel stays onscreen',panelRect)
  // The new heading menu must retain an independent Escape handler between
  // link-property visits, preserving the original document. Focus mode hides the toolbar.
  await p.setViewportSize({width:1440,height:900})
  await openGroup('EDIT LINK')
  await head('wysiwyg',false,'PROPERTY EDIT').click()
  await group.waitFor({state:'hidden'})
  const expand=fr.getByRole('button',{name:'展开标题级别菜单',exact:true}),headMenu=fr.locator('#lmd-heading-levels')
  await expand.click();await headMenu.waitFor()
  await p.keyboard.press('Escape');await headMenu.waitFor({state:'hidden'})
  assert.equal(id(),records.edit,'heading menu Esc leaves the active document unchanged')
  await verifyContents()
  await mark('heading menu has independent Escape before reopening link fields; original titles unmodified',id())
  await b('设置').click();await dialog().getByRole('tab',{name:'编辑与保存',exact:true}).click();await dialog().getByRole('button',{name:'专注写作',exact:true}).click();await b('退出专注').waitFor()
  await openGroup('EDIT LINK')
  const fields=[['显示文字','CHANGED LINK'],['链接地址','right/'+enc+'#right-mark'],['悬停说明（可选）','New explanation']]
  for(const [i,[label,value]]of fields.entries()){
    if(i)await openGroup('CHANGED LINK')
    const input=group.getByRole('textbox',{name:label,exact:true});await input.click();await input.fill(value)
    await escapeField('CHANGED LINK');assert.ok(await b('退出专注').isVisible(),'first Escape must not leave focus mode')
  }
  await mark('all three fields Escape retains the same link and focus mode; IR does not have a WYS property panel',fields.map(f=>f[0]))
  await p.keyboard.press('Escape');await b('退出专注').waitFor({state:'hidden'})
  assert.equal(await link('CHANGED LINK','wysiwyg').getAttribute('href'),'right/'+enc+'#right-mark')
  assert.equal(await link('CHANGED LINK','wysiwyg').getAttribute('title'),'New explanation')
  assert.ok((await readFile(path.join(notes,'Edit.md'))).equals(snapshots.get('Edit.md').data),'property input prematurely saved')
  await p.keyboard.press('End')
  const save=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content'));await p.keyboard.press('Control+s');assert.ok((await save).ok());await ready();await verifyContents(true)
  await mark('link properties save only the true rendered link; literal code examples retained',hash(await readFile(path.join(notes,'Edit.md'))))
  await p.reload();await ready();await verifyDoc('edit','PROPERTY EDIT','wysiwyg')
  await follow('CHANGED LINK','wysiwyg');await p.waitForFunction(want=>new URL(location.href).searchParams.get('doc')===want,records.right);await fr.locator('html[data-mode]').waitFor({state:'attached'});await ready();const reopenedMode=await html.getAttribute('data-mode');assert.ok(Object.hasOwn(modeMap,reopenedMode));await verifyDoc('right','RIGHT TARGET',reopenedMode)
  await mark('reopened updated link resolves exact intended right document',await inside(head(reopenedMode,false,'Exact right destination')))
  await travel('后退','edit','PROPERTY EDIT','wysiwyg')
  await openGroup('CHANGED LINK');await group.getByRole('textbox',{name:'链接地址',exact:true}).fill('missing-again.md#none');await escapeField('CHANGED LINK');await p.waitForTimeout(280)
  await follow('CHANGED LINK','wysiwyg');await notice(/链接对应的文档不在当前文库/);assert.equal(id(),records.edit)
  // A canceled unsaved invalid edit must not affect persisted content. Use actual
  // Ctrl+Z, not direct DOM mutation, to restore the link and confirm target.
  await p.keyboard.press('Control+z');await p.waitForTimeout(280)
  assert.equal(await link('CHANGED LINK','wysiwyg').getAttribute('href'),'right/'+enc+'#right-mark')
  await verifyContents(true);assert.equal(writes.length,1)
  await mark('invalid destination notification, native undo restores link; persisted bytes unchanged',id())
 }catch(e){if(out)await p.screenshot({path:path.join(out,'failure.png'),animations:'disabled'}).catch(()=>{});throw e}
 finally{if(out)await writeFile(path.join(out,'r06-report.json'),JSON.stringify({base,port,passed,records,writes,errors,external},null,2))}
 console.log(JSON.stringify({base,port,passed,writes,errors,external},null,2));assert.deepEqual(errors,[]);assert.deepEqual(external,[])
}finally{
 await ctx?.close();await browser?.close();await svc?.close()
 const resolved=await realpath(tmp);if(path.dirname(resolved)!==tempRoot||!path.basename(resolved).startsWith('LocalMD-R06-links-'))throw Error('cleanup path')
 await rm(resolved,{recursive:true,force:true,maxRetries:3})
}
