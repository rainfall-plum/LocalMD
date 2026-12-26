// Delayed undo snapshots must not change the native selection's active end.
// Run after a build. All fixtures, clipboard permissions and server are isolated.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const wrap=body=>'# Before\n\nKEEP TOP.\n\n'+body+'\n\nKEEP TAIL.\n'
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const modes=['wysiwyg','ir'],labels={wysiwyg:'所见即所得',ir:'即时渲染'}
const shapes=[
 {name:'plain-back100',body:'LEFT_BASE',point:'end',ms:100,selection:'back'},
 {name:'plain-back125',body:'LEFT_BASE',point:'end',ms:125,selection:'back'},
 {name:'plain-back150',body:'LEFT_BASE',point:'end',ms:150,selection:'back'},
 {name:'plain-forward',body:'LEFT_BASETAIL',point:'BASE',ms:125,selection:'forward'},
 {name:'bold-back',body:'LEFT **MARK_BASETAIL** RIGHT',point:'BASE',ms:125,selection:'back'},
 {name:'bold-forward',body:'LEFT **MARK_BASETAIL** RIGHT',point:'BASE',ms:125,selection:'forward'},
 {name:'list-back',body:'- LEFT_BASE\n- KEEP PEER.',point:'end',ms:125,selection:'back'},
 {name:'quote-forward',body:'> LEFT_BASETAIL\n>\n> KEEP QUOTE.',point:'BASE',ms:125,selection:'forward'},
 {name:'cross-format',body:'LEFT **BOLD**QTAIL RIGHT',point:'Q',ms:125,selection:'cross'},
 {name:'collapsed',body:'LEFT_BASE',point:'end',ms:125,selection:'collapsed'}
]
const selected=shapes.flatMap(s=>modes.map(mode=>({...s,mode,id:s.name+'-'+mode}))).filter(s=>process.argv.length<=2||process.argv.slice(2).includes(s.id))
assert.ok(selected.length)
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-rapid-selection-')),notes=path.join(root,'notes')
const out=process.env.QA_EVIDENCE,report={editorHash:await fs.readFile('dist/web/editor.sha256','utf8'),cases:[],pageErrors:[],external:[]}
let svc,browser,ctx
try{
 await fs.mkdir(notes);for(const s of selected)await fs.writeFile(path.join(notes,s.id+'.md'),bytes(wrap(s.body)))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',access:'edit',path:notes}]
 Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
 cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 const server=net.createServer();await new Promise((r,j)=>server.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=server.address().port;await new Promise(r=>server.close(r))
 svc=await createServer(cfg);await svc.app.listen({port:cfg.server.port,host:'127.0.0.1'})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chromium=browser.version()
 ctx=await browser.newContext({viewport:{width:1400,height:900}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent)return;window.qakeys=[];window.addEventListener('keydown',e=>window.qakeys.push([e.key,e.shiftKey,e.isTrusted,performance.now()]),true)})
 for(const s of selected){
  const p=await ctx.newPage(),r={id:s.id,mode:s.mode,ms:s.ms},file=path.join(notes,s.id+'.md')
  report.cases.push(r);p.setDefaultTimeout(15000);p.on('pageerror',e=>report.pageErrors.push(e.message))
  const f=p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(x=>x.url().includes('/editor.html')),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),pane=f.locator('.vditor-'+s.mode+' > .vditor-reset:visible')
  const selection=()=>pane.evaluate(el=>{
    const s=getSelection(),r=s.rangeCount?s.getRangeAt(0):null
    if(!r||!el.contains(s.anchorNode)||!el.contains(s.focusNode))return {outside:true}
    const pos=(n,o)=>{const q=document.createRange();q.selectNodeContents(el);q.setEnd(n,o);return q.toString().length}
    const n=s.anchorNode===s.focusNode
    return {text:s.toString(),anchor:pos(s.anchorNode,s.anchorOffset),focus:pos(s.focusNode,s.focusOffset),sameText:n,collapsed:s.isCollapsed}
  })
  const save=async expected=>{await p.waitForTimeout(200);const saved=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok(),{timeout:10000});await p.keyboard.press('Control+s');await saved;const actual=await fs.readFile(file);r.lastSaved=actual.toString('utf8');assert.deepEqual(actual,expected)}
  try{
   await p.goto(svc.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(s.id+'.md');await p.getByRole('option').filter({hasText:s.id+'.md'}).first().click();await p.waitForFunction(n=>document.title===n,s.id);await ready()
   await p.getByRole('button',{name:labels[s.mode],exact:true}).click();await f.locator('html[data-mode='+s.mode+']').waitFor({state:'attached'});await ready()
   const point=s.point==='end'?'LEFT_BASE':s.point
   // A real pointer click at the measured text boundary, not setSelectionRange.
   const xy=await pane.evaluate((el,t)=>{
     const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n
     while(n=w.nextNode()){
      const i=n.data.indexOf(t);if(i===-1)continue
      const rr=document.createRange();rr.setStart(n,i+t.length);rr.collapse(true);const b=rr.getBoundingClientRect()
      if(b.height>0)return [b.x,b.y+b.height/2]
     }
     throw Error('missing visible text boundary '+t)
   },point)
   const host=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(host.x+xy[0],host.y+xy[1])
   // In a plain paragraph/list End is unambiguous even at terminal newline.
   if(s.point==='end')await p.keyboard.press('End')
   r.start=await selection();assert.ok(r.start.collapsed)
   const toInsert=s.point==='end'?'LEFT_BASE':s.point
   const expand=s.selection==='forward'?'Shift+ArrowRight':'Shift+ArrowLeft'
   const typed=s.body.replace(toInsert,toInsert+'987')
   const desired=s.selection==='forward'?s.body.replace(toInsert,toInsert+'X7'):
     s.selection==='cross'?s.body.replace(toInsert,toInsert+'987Z'):
     s.selection==='collapsed'?s.body.replace(toInsert,toInsert+'98X7'):
     s.body.replace(toInsert,toInsert+'9X')
   r.typed=wrap(typed);r.expected=wrap(desired);await p.keyboard.type('987');const t=performance.now()
   if(s.selection==='forward')for(let i=0;i<3;i++)await p.keyboard.press('ArrowLeft')
   if(s.selection==='cross')for(let i=0;i<4;i++)await p.keyboard.press(expand)
   else if(s.selection!=='collapsed')await p.keyboard.press(expand)
   r.before=await selection()
   if(s.selection==='forward')assert.equal(r.before.text,'9')
   else if(s.selection==='back')assert.equal(r.before.text,'7')
   else if(s.selection==='cross')assert.equal(r.before.text,'Q987')
   else assert.ok(r.before.collapsed)
   await p.waitForTimeout(s.ms);r.mid=await selection()
   // Same native range and direction, no temporary text splitting during a selection.
   assert.deepEqual(r.mid,r.before,'snapshot changed active end or DOM boundary')
   if(s.selection==='cross'){
     for(let i=0;i<(s.mode==='ir'?3:1);i++)await p.keyboard.press(expand)
     r.after=await selection()
     assert.ok(r.after.text.endsWith('Q987')&&r.after.text.startsWith('D'),'crossed the visible formatted run: '+JSON.stringify(r.after))
     assert.equal(r.after.anchor,r.before.anchor);assert.ok(r.after.focus<r.before.focus)
     assert.equal(r.after.sameText,false,'selection must span two native text nodes')
     await p.keyboard.press('ArrowRight');await p.keyboard.type('Z')
   }else if(s.selection==='collapsed'){
     await p.keyboard.press('ArrowLeft');r.after=await selection();assert.ok(r.after.collapsed);await p.keyboard.type('X')
   }else{
     await p.keyboard.press(expand);r.after=await selection()
     assert.equal(r.after.text,s.selection==='forward'?'98':'87');assert.equal(r.after.anchor,r.before.anchor)
     assert.ok(s.selection==='forward'?r.after.focus>r.before.focus:r.after.focus<r.before.focus)
     await p.keyboard.type('X')
   }
   r.elapsed=Math.round(performance.now()-t)
   await save(bytes(r.expected))
   r.keys=await frame().evaluate(()=>window.qakeys);assert.ok(r.keys.some(a=>a[0].startsWith('Arrow')&&a[2]))
   await p.keyboard.press('Control+z');await save(bytes(r.typed))
   await p.keyboard.press('Control+y');await save(bytes(r.expected))
   await p.reload();await ready()
   const raw=f.locator('textarea.vditor-sv:visible');await p.getByRole('button',{name:'分屏预览',exact:true}).click();await raw.waitFor()
   assert.equal(await raw.inputValue(),r.expected);assert.deepEqual(await fs.readFile(file),bytes(r.expected))
   r.pass=true
  }catch(e){r.error=e.message.slice(0,500);r.disk=await fs.readFile(file,'utf8').catch(()=>null);r.last=await selection().catch(()=>null)}
  finally{await p.close();if(out)await fs.writeFile(out,JSON.stringify(report,null,2));console.log(JSON.stringify({id:s.id,pass:r.pass,error:r.error,first:r.before?.text,mid:r.mid?.text,second:r.after?.text,elapsed:r.elapsed,actual:r.lastSaved}))}
 }
}finally{await ctx?.close();await browser?.close();await svc?.close();if(out)await fs.writeFile(out,JSON.stringify(report,null,2));if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('localmd-rapid-selection-'))await fs.rm(root,{recursive:true,force:true})}
assert.ok(report.cases.every(x=>x.pass));assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.external,[])
