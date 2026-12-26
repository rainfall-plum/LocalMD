// Independent browser acceptance: actual mouse selection and trusted keyboard/clipboard events.
// Set LOCALMD_BROWSER_EXECUTABLE on non-Windows hosts; never use a real note directory.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {parse} from 'yaml'
// The public launcher is Windows-only; non-Windows UI QA constructs the same
// Config with only test paths overridden, without changing server code.
const config=async()=>process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
import {createServer} from '../dist/server/server.js'
const phase=process.argv[2]||'seams',only=process.argv.slice(3),evidence=process.env.QA_EVIDENCE
assert.ok(['seams','clip'].includes(phase),'expected seams or clip test phase')
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-editor-cross-')),notes=path.join(dir,'notes')
const byte=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),dec=b=>b.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n')
const tick=String.fromCharCode(96),fence=tick.repeat(3),start='<!-- localmd:toc:start -->',end='<!-- localmd:toc:end -->'
const pre='# Outer {outer}\n\nKeep left.\n\n',post='\n\n## Tail {tail}\n\n- KEEP item\n\n| Left | Right |\n| --- | --- |\n| stable | stable |\n\n'+fence+'text\nFENCE_SENTINEL\n'+fence+'\n\n<!-- normal comment -->\n\nFINAL_SENTINEL\n'
const variants=[
 ['plain','ALPHA','BRAVO\nCHARLIE','ALPHA','BRAVO'],
 ['left-bold','**ALPHA**','BRAVO\nCHARLIE','ALPHA','BRAVO'],
 ['left-mixed','**Bold** '+tick+'CODE'+tick+' ALPHA','BRAVO\nCHARLIE','ALPHA','BRAVO'],
 ['right-bold','ALPHA','**BRAVO**\nCHARLIE','ALPHA','BRAVO'],
 ['right-code','ALPHA',tick+'BRAVO'+tick+'\nCHARLIE','ALPHA','BRAVO'],
 ['right-later-format','ALPHA','BRAVO\n*CHARLIE*','ALPHA','BRAVO'],
 ['mixed','**中文** ALPHA','BRAVO '+tick+'CODE'+tick+'\nCHARLIE','ALPHA','BRAVO'],
 ['left-soft','LEFT\nALPHA','BRAVO\nCHARLIE','ALPHA','BRAVO'],
 ['left-link','[ALPHA](#tail)','BRAVO\nCHARLIE','ALPHA','BRAVO'],
 ['right-link','ALPHA','[BRAVO](#tail)\nCHARLIE','ALPHA','BRAVO'],
]
const cases=[]
for(const [name,a,b,left,right] of variants)for(const mode of ['wysiwyg','ir'])for(const key of ['Backspace','Delete']){
 if(mode==='ir'&&['left-bold','right-bold','left-mixed','right-code','mixed','left-link','right-link'].includes(name))continue
 cases.push({id:'seam-'+name+'-'+mode+'-'+key,mode,key,raw:pre+a+'\n\n'+b+post,target:key==='Delete'?left:right,expect:pre+a+'\n'+b+post,kind:'seam'})
}
for(const mode of ['wysiwyg','ir'])for(const key of ['Backspace','Delete']){
 const raw=pre+'ALPHA\n\nBRAVO\nCHARLIE'+post
 cases.push({id:'seam-repeat-'+mode+'-'+key,mode,key,raw,target:key==='Delete'?'ALPHA':'BRAVO',expect:pre+'ALPHABRAVO\nCHARLIE'+post,kind:'seam',repeat:true})
 const simple=pre+'ALPHA\n\nBRAVO'+post
 cases.push({id:'normal-'+mode+'-'+key,mode,key,raw:simple,target:key==='Delete'?'ALPHA':'BRAVO',expect:pre+'ALPHABRAVO'+post,kind:'seam'})
}
for(const mode of ['wysiwyg','ir','sv'])for(const type of ['inline','fence']){
 const body=type==='inline'?'Keep '+tick+'LEFT MASK RIGHT'+tick+' and suffix.':fence+'text\nBEFORE\nLEFT MASK RIGHT\nAFTER\n'+fence
 cases.push({id:'clip-'+type+'-'+mode,mode,raw:pre+body+post,expect:pre+body.replace('MASK',type==='inline'&&mode!=='sv'?'中文 X Y': '中文 X\nY')+post,target:'MASK',payload:'中文 X\nY',kind:'clip',type})
}
const selected=cases.filter(c=>(phase==='seams'?c.kind==='seam':c.kind==='clip')&&(!only.length||only.includes(c.id)))
assert.ok(selected.length>0,'no matching regression cases')
const report={phase,fixtureCount:selected.length,tests:[],errors:[],external:[]}
let svc,browser,ctx
const nameBy={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
try{
 await fs.mkdir(notes);for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),byte(c.raw))
 const cfg=await config();cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
 cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.save.draftDelayMs=350;cfg.save.draftMaxWaitMs=700;cfg.ui.mode='wysiwyg'
 const server=net.createServer();await new Promise((r,j)=>server.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=server.address().port;await new Promise(r=>server.close(r));svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-component-update','--disable-sync']})
 report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1440,height:900}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true');else{window.qaEvents=[];for(const ev of ['keydown','paste','copy','pointerdown','pointerup'])window.addEventListener(ev,e=>window.qaEvents.push([ev,e.key||'',e.isTrusted]),true)}})
 for(const c of selected){
  const p=await ctx.newPage(),file=path.join(notes,c.id+'.md'),rec={id:c.id,mode:c.mode,expected:c.expect,errors:[]};p.setDefaultTimeout(7500);p.on('pageerror',e=>rec.errors.push(e.message));report.tests.push(rec)
  const f=p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(fr=>fr.url().includes('/editor.html')),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const field=f.locator('textarea.vditor-sv:visible'),pane=f.locator('.vditor-'+c.mode+'>.vditor-reset:visible')
  const mode=async m=>{await p.getByRole('button',{name:nameBy[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
  const save=async()=>{const response=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok(),{timeout:2500}).catch(()=>null);await p.keyboard.press('Control+s');await response;return fs.readFile(file)}
  const locate=async(s,side,span=false,scope=pane)=>{
    if(c.mode==='sv'){await field.focus();await field.evaluate((e,[s,side,span])=>{let i=e.value.indexOf(s);if(i<0)throw Error('missing '+s);let j=i+(side==='end'?s.length:0);e.setSelectionRange(j,span?i+s.length:j)},[s,side,span]);return}
    await scope.scrollIntoViewIfNeeded();const pos=await scope.evaluate((e,s)=>{let iter=document.createTreeWalker(e,NodeFilter.SHOW_TEXT),n;while(n=iter.nextNode()){const i=n.data.indexOf(s);if(i<0)continue;let r=document.createRange();r.setStart(n,i);r.setEnd(n,i+s.length);let rr=r.getBoundingClientRect();if(rr.width<=0||rr.height<=0)continue;return [rr.x+.1,rr.y+rr.height/2,rr.right-.1,rr.y+rr.height/2]}throw Error('missing visible '+s)},s)
    const host=await p.locator('iframe.lmd-editor').boundingBox();const ps=[[host.x+pos[0],host.y+pos[1]],[host.x+pos[2],host.y+pos[3]]];await p.mouse.move(...ps[side==='end'?1:0]);await p.mouse.down();if(span)await p.mouse.move(...ps[side==='end'?0:1],{steps:10});await p.mouse.up()
  }
  try{
    rec.stage='open';await p.goto(svc.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md');await p.getByRole('option').filter({hasText:c.id+'.md'}).first().click();await p.waitForFunction(id=>document.title===id,c.id);await ready();await mode(c.mode)
    const format=p.getByRole('button',{name:'允许转换',exact:true});if(await format.isVisible())await format.click()
    if(c.kind==='seam'){
      rec.stage='select';await locate(c.target,c.key==='Delete'?'end':'start');await p.keyboard.press(c.key==='Delete'?'End':'Home')
      rec.selection=await frame().evaluate(()=>{const s=getSelection();return {text:s.anchorNode?.textContent,offset:s.anchorOffset,collapsed:s.isCollapsed}})
      rec.beforeDOM=await pane.evaluate(e=>e.innerHTML.slice(0,5000))
      rec.stage='delete';await p.keyboard.press(c.key);if(c.repeat){await p.waitForTimeout(300);await p.keyboard.press(c.key)}await p.waitForTimeout(350);rec.afterDOM=await pane.evaluate(e=>e.innerHTML.slice(0,5000))
    }else{
      rec.stage='copy';let scope=pane
      if(c.type==='fence'&&c.mode==='wysiwyg'){const block=pane.locator('[data-type=code-block]').first();await block.locator('.vditor-wysiwyg__preview').click();scope=block.locator('pre.vditor-wysiwyg__pre code:visible')}
      if(c.type==='fence'&&c.mode==='ir'){scope=pane.locator('[data-type=code-block]').first().locator('pre:not([data-render]) code:visible').first();if(!await scope.isVisible())await pane.locator('[data-type=code-block]').first().getByText('MASK',{exact:false}).first().click()}
      await locate(c.target,'start',true,scope)
      const selection=c.mode==='sv'?await field.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)):await frame().evaluate(()=>getSelection().toString());assert.equal(selection,c.target)
      await p.evaluate(()=>navigator.clipboard.writeText('CLIP_SENTINEL'))
      await p.keyboard.press('Control+c');rec.copy=await p.evaluate(()=>navigator.clipboard.readText());assert.equal(rec.copy,c.target)
      // Multiline inline code in rich modes maps LF to spaces; source mode is
      // intentionally literal. Fenced multiline must remain unchanged.
      rec.stage='paste';await p.evaluate(s=>navigator.clipboard.writeText(s),c.payload);await p.keyboard.press('Control+v');await p.waitForTimeout(350)
      // Source inline preserves the literal newline inside the source.
    }
    rec.stage='save';const result=await save();rec.actual=dec(result);rec.events=await frame().evaluate(()=>window.qaEvents||[]);assert.deepEqual(result,byte(c.expect),'exact source mismatch')
    rec.stage='undo';await p.keyboard.press('Control+z');if(c.repeat){await p.waitForTimeout(280);await p.keyboard.press('Control+z')}await p.waitForTimeout(280);rec.undo=dec(await save());assert.equal(rec.undo,c.raw)
    rec.stage='redo';await p.keyboard.press('Control+y');if(c.repeat){await p.waitForTimeout(280);await p.keyboard.press('Control+y')}await p.waitForTimeout(280);rec.redo=dec(await save());assert.equal(rec.redo,c.expect)
    assert.deepEqual(rec.errors,[]);assert.ok(rec.events.some(e=>e[0]==='keydown'&&e[2]===true));if(c.kind==='clip')assert.ok(rec.events.some(e=>e[0]==='paste'&&e[2]===true));rec.pass=true;rec.stage='done'
  }catch(e){rec.error=String(e.message).slice(0,1500);rec.current=await fs.readFile(file).then(dec);rec.body=await p.locator('body').innerText().then(s=>s.slice(0,500)).catch(()=>null)}
  finally{await p.close();console.log(rec.id,rec.stage,rec.pass?'PASS':rec.error);if(evidence)await fs.writeFile(evidence,JSON.stringify(report,null,2))}
 }
}finally{
 await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await svc?.close().catch(()=>{})
 if(evidence)await fs.writeFile(evidence,JSON.stringify(report,null,2))
 const proof=await fs.realpath(dir);if(path.dirname(proof)===await fs.realpath(os.tmpdir())&&path.basename(proof).startsWith('localmd-editor-cross-'))await fs.rm(proof,{recursive:true,force:true})
}
assert.ok(report.tests.every(t=>t.pass),'editor cross checks failed');assert.deepEqual(report.external,[])
