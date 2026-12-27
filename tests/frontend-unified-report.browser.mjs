// Standalone, opt-in reproduction for the sixteen editor-core findings.
// QA-003/007/008/009 have the independent real-GUI frontend-ui-four.browser.mjs suite.
// Only synthetic temporary notes and an OS-selected localhost port.
// Actual UI keyboard/pointer operations. Native selection fixture uses DOM,
// never Vditor methods or the product history/source-serialization helpers.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import sharp from 'sharp'
import {fixtureConfig,observeSourceRequests,readFixtureFiles,confirmClosed} from './frontend-release-evidence.mjs'
import {createServer} from '../dist/server/server.js'

const out=process.env.QA_EVIDENCE
assert(out&&path.isAbsolute(out),'use new absolute QA_EVIDENCE filename')
await(await fs.open(out,'wx')).close()
const sha=x=>createHash('sha256').update(x).digest('hex')
const report={commit:process.env.QA_COMMIT||'unspecified',editor:sha(await fs.readFile('dist/web/editor.html')),cases:[],errors:[],external:[],writes:[]}
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-frontend-unified-')),notes=path.join(tmp,'notes')
const cases=[]
const add=(id,body,mode,run)=>cases.push({id,body,mode,run})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async(fn,msg,ms=5000)=>{const end=Date.now()+ms;do{if(await fn())return;await sleep(65)}while(Date.now()<end);throw Error(msg)}
const tick=String.fromCharCode(96)
const canonical=s=>s.replaceAll('\r\n','\n').replace(/^\ufeff/,'')
const eqBody=(got,want)=>assert.equal(canonical(got).trimEnd(),canonical(want).trimEnd())
const stripZero=s=>s.replaceAll('\u200b','')
const backslash=String.fromCharCode(92)

add('001','* First item\n* Second item\n','sv',async a=>{
 await a.selectSource('Second item',11);await a.key('End');await a.key('Tab')
 const src=await a.source()
 assert.doesNotMatch(src,/undefined/);assert.match(src,/\n {2,4}[*+-] Second item/)
 await a.key('Shift+Tab');eqBody(await a.source(),a.body)
})
for(const mode of ['ir','wysiwyg']){
 add('002-'+mode,'* First item\n* Second item\n',mode,async a=>{
  await a.caret('Second item',11);await a.key('End');await a.key('Tab');await a.settle()
  assert.equal(await a.pane().evaluate(e=>e.contains(document.getSelection()?.focusNode)),true)
  assert.equal(await a.pane().locator('li li').count(),1,'Tab must nest actual list item')
  await a.key('Shift+Tab');await a.settle()
  assert.equal(await a.pane().locator('li li').count(),0);await a.mode('sv')
  assert.match(await a.source(),/^[*+-] First item\n[*+-] Second item/m)
 })
}
add('004','a '+tick+' b\n','wysiwyg',async a=>{
 await a.selectRich('a '+tick+' b',0,'a '+tick+' b',5);await a.tool('inline-code')
 assert.equal(stripZero(await a.pane().locator('code').textContent()),'a '+tick+' b')
 await a.pane().locator('code').click();await a.key('Control+z');await a.settle();assert.equal(await a.pane().locator('code').count(),0)
 await a.pane().getByText('a '+tick+' b',{exact:true}).click();await a.key('Control+y');await a.settle();assert.equal(stripZero(await a.pane().locator('code').textContent()),'a '+tick+' b')
 await a.mode('sv');const code=a.preview().locator('code')
 assert.equal(await code.count(),1);assert.equal(await code.textContent(),'a '+tick+' b')
 await a.saveReload();assert.equal(await a.preview().locator('code').textContent(),'a '+tick+' b')
})
for(const mode of ['wysiwyg','ir']){
 add('005-'+mode,'first\n',mode,async a=>{
  await a.caret('first',5);await a.key('Shift+Enter');await a.p.keyboard.type('second');await a.settle()
 await a.key('Control+z');await a.settle();assert.doesNotMatch(await a.pane().textContent(),/second/)
 await a.key('Control+y');await a.settle();assert.match(await a.pane().textContent(),/second/)
 await a.mode('sv')
  const src=await a.source()
  assert.match(src,/first(?: {2,}|\\)\nsecond/,'must retain Markdown hard break')
  assert.equal(await a.preview().locator('p').count(),1)
  assert.equal(await a.preview().locator('p br').count(),1)
  await a.saveReload();eqBody(await a.source(),src)
 })
}
add('006','plain\n\n','ir',async a=>{
 await a.caret('plain',5);await a.key('Enter');await a.key('Control+i');await a.mode('sv')
 assert.doesNotMatch(await a.source(),/\*|_/,'empty pending italic cannot create literal markers')
})
add('006-typed','plain\n\n','ir',async a=>{
 await a.caret('plain',5);await a.key('Enter');await a.key('Control+i');await a.p.keyboard.type('freshitalic');await a.mode('sv')
 assert.equal(await a.preview().locator('em').textContent(),'freshitalic')
 await a.saveReload();assert.equal(await a.preview().locator('em').textContent(),'freshitalic')
})
add('006-combined','plain\n\n','ir',async a=>{
 await a.caret('plain',5);await a.key('Enter');await a.key('Control+b');await a.key('Control+i');await a.p.keyboard.type('both');await a.mode('sv')
 assert.equal(await a.preview().locator('strong').textContent(),'both')
 assert.equal(await a.preview().locator('em').textContent(),'both')
 await a.saveReload()
})
add('010','# Heading\n\nBody\n','sv',async a=>{
 await a.selectSource('Heading',7);await a.key('End');await a.p.keyboard.type('X')
 const changed=await a.source()
 await a.p.getByRole('button',{name:'设置',exact:true}).click()
 const dlg=a.p.getByRole('dialog');await dlg.getByRole('tab',{name:'工作区',exact:true}).click();await dlg.getByRole('button',{name:'生成或更新目录',exact:true}).click()
 await dlg.waitFor({state:'hidden'});await a.p.getByText('目录已更新，请在分屏中核对后保存。',{exact:true}).waitFor();await wait(async()=>{try{return (await a.source()).includes('<!-- localmd:toc:start -->')}catch{return false}},'same TOC completion');await a.settle();const generated=await a.source()
 assert.notEqual(generated,changed)
 await a.sourceArea().focus();await a.key('Control+z');await a.settle();eqBody(await a.source(),changed)
 await a.key('Control+z');await a.settle();eqBody(await a.source(),a.body)
 await a.key('Control+y');await a.settle();eqBody(await a.source(),changed)
 await a.key('Control+y');await a.settle();eqBody(await a.source(),generated)
 a.record.history={original:a.body,changed,generated,redo:await a.source()}
})
add('011','| A | B |\n| --- | --- |\n| One | Two |\n| Three | Four |\n','wysiwyg',async a=>{
 const table=a.pane().locator('table'),panel=a.fr.locator('.vditor-panel--none:visible')
 const shape=()=>table.evaluate(t=>Array.from(t.rows,tr=>Array.from(tr.cells,td=>td.textContent.trim())))
 const original=await shape()
 await a.pane().getByText('One',{exact:true}).click()
 const row=panel.locator('[data-lmd-field="行数"] input'),col=panel.locator('[data-lmd-field="列数"] input')
 await row.waitFor()
 await row.fill('4');await wait(async()=>await table.locator('tr').count()===4,'empty row growth failed')
 await row.fill('3');await wait(async()=>await table.locator('tr').count()===3,'empty row shrink failed')
 assert.deepEqual(await shape(),original)
 await row.fill('1');await a.settle()
 assert.deepEqual(await shape(),original,'nonempty row refusal must preserve every cell')
 assert.equal(await row.inputValue(),'3')
 const refusal=a.fr.getByText(/行或列包含正文，已保留数据/).first();await refusal.waitFor();const rowNotice=await refusal.textContent()
 await col.fill('3');await wait(async()=>(await shape())[0].length===3,'empty column growth failed')
 await col.fill('2');await wait(async()=>(await shape())[0].length===2,'empty column shrink failed')
 assert.deepEqual(await shape(),original)
 await col.fill('1');await a.settle()
 assert.deepEqual(await shape(),original,'nonempty column refusal must preserve every cell')
 assert.equal(await col.inputValue(),'2');await refusal.waitFor();a.record.blocked={original,after:await shape(),rows:await row.inputValue(),columns:await col.inputValue(),rowNotice,columnNotice:await refusal.textContent()}
 // Explicit per-row delete remains accessible and must remain undoable.
 await a.pane().getByText('Three',{exact:true}).click()
 await panel.locator('button[data-type=deleteRow]').click();await wait(async()=>await table.locator('tr').count()===2,'explicit delete failed')
 await a.pane().getByText('One',{exact:true}).click();await a.key('Control+z');await wait(async()=>await table.locator('tr').count()===3,'explicit delete Undo failed')
 assert.deepEqual(await shape(),original)
 // The prior Undo is a genuine no-op save (the original file is intact).
 // Add a real ordinary cell edit to prove the table can still commit and
 // reopen after the two nonempty resize refusals and explicit-row Undo.
 await a.caret('One',3);await a.p.keyboard.type('X');await wait(async()=>JSON.stringify(await shape())===JSON.stringify([['A','B'],['OneX','Two'],['Three','Four']]),'ordinary cell edit after refusal')
 await a.mode('sv');assert.match(await a.source(),/Three/);assert.match(await a.source(),/Four/);assert.match(await a.source(),/OneX/)
 await a.saveReload();assert.deepEqual(await a.preview().locator('table').evaluate(t=>Array.from(t.rows,tr=>Array.from(tr.cells,td=>td.textContent.trim()))),[['A','B'],['OneX','Two'],['Three','Four']])
})
for(const mode of ['wysiwyg','ir']){
 add('012-'+mode,'hard one'+backslash+'\nhard two\n',mode,async a=>{
  await a.mode('sv');const source=await a.source()
  assert.match(source,/hard one(?: {2,}|\\)\nhard two/)
 })
}
for(const mode of ['wysiwyg','ir']){
 add('012-edit-'+mode,'hard one'+backslash+'\nhard two\n\nSoft A\nSoft B\n','sv',async a=>{
  await a.p.evaluate(()=>localStorage.setItem('localmd.ui.allowMarkdownConversion','false'))
  await a.p.reload();await a.p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  await a.mode('sv');await a.mode(mode)
  await a.caret('hard two',8);await a.p.keyboard.type('X');await a.mode('sv')
  const actual=await a.source()
  assert.match(actual,/hard one(?: {2,}|\\)\nhard twoX/)
  assert.match(actual,/Soft A\nSoft B/)
  await a.saveReload()
  await a.p.evaluate(()=>localStorage.setItem('localmd.ui.allowMarkdownConversion','true'))
  await a.p.reload();await a.p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 })
}
add('013','plain alpha\n\nplain beta\n','ir',async a=>{
 await a.selectRich('plain beta',10,'plain alpha',0);await a.key('Control+i');await a.settle()
 assert.equal(await a.pane().locator('p').count(),2);assert.equal(await a.pane().locator('em').count(),2)
 await a.key('Control+z');await a.settle();assert.equal(await a.pane().locator('p').count(),2);assert.equal(await a.pane().locator('em').count(),0)
 await a.key('Control+y');await a.settle();assert.equal(await a.pane().locator('em').count(),2)
 await a.mode('sv')
 assert.equal(await a.preview().locator('p').count(),2)
 assert.deepEqual(await a.preview().locator('em').allTextContents(),['plain alpha','plain beta'])
})
add('013-partial','before alpha tail\n\nleft beta after\n','ir',async a=>{
 await a.selectRich('beta',4,'alpha',0);await a.key('Control+i');await a.settle()
 assert.equal(await a.pane().locator('em').count(),2)
 const point=await a.pane().evaluate(e=>{
  const s=getSelection(),anchor=s.anchorNode,focus=s.focusNode
  return {anchor:anchor?.textContent,ao:s.anchorOffset,focus:focus?.textContent,fo:s.focusOffset}
 })
 assert.equal(point.anchor,'left beta');assert.equal(point.ao,9)
 assert.equal(point.focus,'alpha tail');assert.equal(point.fo,0)
 await a.mode('sv')
 assert.deepEqual(await a.preview().locator('em').allTextContents(),['alpha tail','left beta'])
 assert.deepEqual(await a.preview().locator('p').allTextContents(),['before alpha tail','left beta after'])
 await a.saveReload()
})
add('014','undo alpha\n\nundo beta\n','sv',async a=>{
 await a.selectSource('undo alpha',0,'undo beta',9);await a.key('Control+b');await a.settle();await a.preview().locator('strong').first().waitFor()
 assert.equal(await a.preview().locator('p').count(),2)
 assert.deepEqual(await a.preview().locator('strong').allTextContents(),['undo alpha','undo beta'])
 const formatted=await a.source();await a.sourceArea().focus();await a.key('Control+z');await a.settle();eqBody(await a.source(),a.body)
 await a.key('Control+y');await a.settle();eqBody(await a.source(),formatted);await a.saveReload()
})
for(const mode of ['ir','sv']){
 add('015-'+mode,'one two three\n',mode,async a=>{
  if(mode==='sv')await a.selectSource('three',5);else await a.caret('three',5)
  await a.p.keyboard.type('X');await a.mode(mode==='sv'?'ir':'sv')
  if(mode==='sv')await a.caret('threeX',6);else await a.sourceArea().focus()
  await a.key('Control+z');await a.settle();await a.mode('sv');eqBody(await a.source(),a.body)
 })
}
add('017','quote alpha\n\nquote beta\n','wysiwyg',async a=>{
 await a.selectRich('quote alpha',0,'quote beta',10);await a.tool('quote');await a.settle()
 assert.equal(await a.pane().locator('blockquote p').count(),2)
 await a.pane().getByText('quote beta',{exact:true}).click();await a.key('Control+z');await a.settle();assert.equal(await a.pane().locator('blockquote').count(),0)
 await a.pane().getByText('quote beta',{exact:true}).click();await a.key('Control+y');await a.settle();assert.equal(await a.pane().locator('blockquote p').count(),2)
 await a.mode('sv')
 assert.deepEqual(await a.preview().locator('blockquote p').allTextContents(),['quote alpha','quote beta'])
})
add('018','link ] edge\n','wysiwyg',async a=>{
 await a.selectRich('link ] edge',0,'link ] edge',11);await a.tool('link');const group=a.fr.getByRole('group',{name:'链接属性'})
 await group.getByRole('textbox',{name:'链接地址'}).fill('Lobby.md');await a.key('Escape');await a.mode('sv')
 const link=a.preview().getByRole('link',{name:'link ] edge',exact:true})
 assert.equal(await link.getAttribute('href'),'Lobby.md');await a.saveReload()
 assert.equal(await a.preview().getByRole('link',{name:'link ] edge',exact:true}).count(),1)
})
add('019','![old alt](sample.png "QA title")\n','wysiwyg',async a=>{
 await a.pane().locator('img').first().click()
 const group=a.fr.getByRole('group',{name:'图片属性'})
 await group.getByRole('textbox',{name:'替代文字'}).fill('red ] line');await a.key('Escape');await a.settle()
 await a.pane().locator('img').click();await a.key('Escape');await a.key('Control+z');await a.settle();assert.equal(await a.pane().locator('img').first().getAttribute('alt'),'old alt')
 await a.key('Control+y');await a.settle();assert.equal(await a.pane().locator('img').first().getAttribute('alt'),'red ] line')
 await a.mode('sv')
 const image=a.preview().locator('img').first()
 assert.equal(await image.getAttribute('alt'),'red ] line');assert.equal(await image.getAttribute('title'),'QA title')
 await a.saveReload();assert.equal(await a.preview().locator('img').first().getAttribute('alt'),'red ] line')
})
for(const mode of ['wysiwyg','ir']){
 add('020-'+mode,'![red '+backslash+'] line](sample.png "QA title")\n',mode,async a=>{
  const pane=a.pane()
  assert.equal(await pane.locator('img').first().getAttribute('alt'),'red ] line')
  assert.doesNotMatch(stripZero(await pane.innerText()),/title=|\/>|\\\] line"/)
  await a.mode('sv');assert.equal(await a.preview().locator('img').first().getAttribute('alt'),'red ] line')
 })
}
add('021','[abcdef](Lobby.md)\n','wysiwyg',async a=>{
 await a.caret('abcdef',3);await a.tool('link');await a.key('Escape');await a.mode('sv')
 eqBody(await a.source(),a.body)
})

const chosen=cases.filter(c=>!process.env.QA_CASES||process.env.QA_CASES.split(',').some(id=>c.id===id||c.id.startsWith(id+'-')))
assert(chosen.length,'no selected cases')
let browser,svc,ctx
try{
 await fs.mkdir(notes);await fs.writeFile(path.join(notes,'Lobby.md'),'# Lobby\n');await sharp({create:{width:24,height:16,channels:3,background:'#b52121'}}).png().toFile(path.join(notes,'sample.png'))
 for(const c of chosen)await fs.writeFile(path.join(notes,'QA-'+c.id+'.md'),c.body)
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r))
 const port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(port,17680);assert.notEqual(port,18680)
 const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual'},ui:{mode:'sv'}})
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-sync','--disable-extensions']})
 report.chrome=browser.version();report.port=cfg.server.port
 ctx=await browser.newContext({viewport:{width:1440,height:950},serviceWorkers:'block'});observeSourceRequests(ctx,report.writes)
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent&&localStorage.getItem('localmd.ui.allowMarkdownConversion')===null)localStorage.setItem('localmd.ui.allowMarkdownConversion','true')})
 const finalFiles=new Map([['Lobby.md','# Lobby\n'],['sample.png',await fs.readFile(path.join(notes,'sample.png'))],...chosen.map(c=>['QA-'+c.id+'.md',c.body])])
 const p=await ctx.newPage();p.setDefaultTimeout(5000);p.on('pageerror',e=>report.errors.push(e.message));await p.goto(svc.ticket())
 const fr=p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(f=>f.url().includes('/editor.html'))
 const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const settle=async()=>{await p.waitForTimeout(250);await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))}
 const sourceArea=()=>fr.locator('textarea.vditor-sv:visible')
 const source=()=>sourceArea().inputValue()
 const preview=()=>fr.locator('.vditor-preview > .vditor-reset:visible')
 const label={sv:'分屏预览',ir:'即时渲染',wysiwyg:'所见即所得'}
 const open=async c=>{await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill('QA-'+c.id+'.md');await p.getByRole('option').filter({hasText:'QA-'+c.id+'.md'}).first().click();await ready()}
 let currentMode
 const mode=async m=>{
  if(await fr.locator('html[data-mode='+m+']').count()===0)await p.getByRole('button',{name:label[m],exact:true}).click()
  await fr.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();await settle();currentMode=m
  const accept=fr.getByRole('button',{name:'允许转换',exact:true});if(await accept.isVisible()){await accept.click();await settle()}
 }
 const pane=()=>fr.locator(currentMode==='ir'?'.vditor-ir > .vditor-reset:visible':'.vditor-wysiwyg > .vditor-reset:visible')
 const key=k=>p.keyboard.press(k)
 const tool=async k=>{
  const button=fr.locator('button[data-type="'+k+'"]')
  if(!await button.isVisible()){
   const more=fr.getByRole('button',{name:/更多格式/});if(await more.isVisible())await more.click()
  }
  await button.click();await settle()
 }
 const selectSource=async(token,a,last=token,b=a)=>{
  await sourceArea().click();await sourceArea().evaluate((e,{token,a,last,b})=>{
   const x=e.value.indexOf(token),y=e.value.indexOf(last);if(x<0||y<0)throw Error('source fixture token missing')
   const start=x+a,end=y+b;e.setSelectionRange(Math.min(start,end),Math.max(start,end),start>end?'backward':'forward')
  },{token,a,last,b})
 }
 const selectRich=async(token,a,last=token,b=a)=>{
  await pane().getByText(token,{exact:false}).first().click()
  await pane().evaluate((el,{token,a,last,b})=>{
   // For these plain-text fixtures choose actual rendered text nodes only.
   const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),nodes=[]
   for(let n=w.nextNode();n;n=w.nextNode())if(n.parentElement?.getClientRects().length&&!n.parentElement.closest('.vditor-ir__marker,button,[contenteditable=false]'))nodes.push(n)
   const pos=(t,o)=>{const n=nodes.find(n=>n.data.includes(t));if(!n)throw Error('rich fixture token missing: '+t);return [n,n.data.indexOf(t)+o]}
   const [an,ao]=pos(token,a),[fn,fo]=pos(last,b)
   getSelection().setBaseAndExtent(an,ao,fn,fo)
  },{token,a,last,b})
  const r=await pane().evaluate(e=>({inside:e.contains(getSelection().focusNode),collapsed:getSelection().isCollapsed,text:getSelection().toString()}))
  assert.ok(r.inside,'fixture selection escaped editor')
  if(token!==last)assert.ok(!r.collapsed,'cross-block selection missing')
 }
 const caret=(t,o)=>selectRich(t,o)
 for(const c of chosen){
  const rec={id:c.id,mode:c.mode,status:'NOT_RUN'};report.cases.push(rec)
  try{
   await open(c);await mode(c.mode)
   const name='QA-'+c.id+'.md',file=path.join(notes,name),prior=await fs.readFile(file),writesStart=report.writes.length
   rec.original=prior.toString('utf8')
   const saveReload=async()=>{
    const want=await source();await sourceArea().focus();await key('Control+s')
    await wait(async()=>report.writes.slice(writesStart).some(w=>w.status===200)&&canonical(await fs.readFile(file,'utf8')).trimEnd()===canonical(want).trimEnd(),'disk bytes did not reflect explicit save',7000)
    const disk=await fs.readFile(file,'utf8'),writes=report.writes.slice(writesStart);assert.equal(writes.length,1,'explicit save must commit once');assert.equal(writes[0].method,'PUT');assert.equal(writes[0].status,200);assert.equal(disk,writes[0].text);eqBody(want,disk)
    await p.reload();await ready();await mode('sv');const reopened=await source();eqBody(reopened,want);rec.saved=true;rec.saveProof={want,disk,reopened};finalFiles.set(name,disk)
   }
   await c.run({p,fr,frame,mode,pane,source,sourceArea,preview,key,tool,selectSource,selectRich,caret,saveReload,settle,body:c.body,record:rec})
   rec.writes=report.writes.slice(writesStart);if(!rec.saved){assert.deepEqual(await fs.readFile(file),prior,'unexpected disk write');assert.deepEqual(rec.writes,[])}
   rec.disk=await fs.readFile(file,'utf8');rec.status='PASS'
  }catch(e){
   rec.status='FAIL';rec.error=e.stack
   try{rec.source=await sourceArea().count()?await source():null;rec.dom=await frame()?.locator('.vditor-reset:visible').first().innerHTML();rec.active=await frame()?.evaluate(()=>({tag:document.activeElement?.tagName,name:document.activeElement?.getAttribute('data-type'),selection:getSelection()?.toString()}))}catch{}
  }
  console.log(rec.id+' '+rec.status+(rec.error?' '+rec.error.split('\n')[0]:''))
  await fs.writeFile(out,JSON.stringify(report,null,2))
 }
 report.fixtureFiles=await readFixtureFiles(notes,finalFiles)
}catch(e){report.fatal=e.stack}
finally{
 try{report.cleanup=await confirmClosed(ctx,browser,svc,report.port)}catch(e){report.fatal??=String(e.stack||e)}
 // Synthetic files retained in the uniquely named temporary test directory
 // until the first failure has been reviewed. No shared directory removal.
 report.syntheticDirectory=tmp
 await fs.writeFile(out,JSON.stringify(report,null,2))
}
if(report.external.length||report.errors.length||report.fatal||report.cases.flatMap(c=>c.writes??[]).length!==report.writes.length||report.cases.some(x=>x.status!=='PASS')||report.cases.length!==chosen.length)process.exitCode=1
