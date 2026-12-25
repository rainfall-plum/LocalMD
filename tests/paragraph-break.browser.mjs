// Run after build: node tests/paragraph-break.browser.mjs (headless Chrome; isolated local library).
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import os from 'node:os'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-parabreak-')),notes=path.join(root,'notes')
const pre='# Before\n\n- KEEP\n\n', post='\n\n## After\n\nTAIL\n', encode=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const cases=[
 ['back','wysiwyg','Backspace','A\n\nB\nC\n'],['forward','wysiwyg','Delete','A\n\nB\nC\n'],
 ['rich','wysiwyg','Backspace','A\n\nB\nC\n','rich'],['rich-forward','wysiwyg','Delete','A\n\nB\nC\n','rich'],
 ['mixed','wysiwyg','Backspace','ALPHA\n\nBRAVO\nCHARLIE\nDELTA'],
 ['partial','wysiwyg','Delete','A\n\nB\nC'],['partial-rich','wysiwyg','Backspace','A\n\nB\nC','rich'],
 ['partial-ir','ir','Backspace','A\n\nB\nC'],['partial-caret','wysiwyg','Delete','A\n\nB\nC'],['partial-unicode','wysiwyg','Backspace','甲\n\n乙\n丙'],
 ['partial-punctuation','wysiwyg','Delete','alpha_beta\n\ncharlie (1)\nC'],
 ['normal','wysiwyg','Backspace','A\n\nB'],['blank','wysiwyg','Backspace','A\n\nB\nC\n'],
 ['soft','wysiwyg','Backspace','A\n\nB\nC\n'],['ir-forward','ir','Delete','A\n\nB\nC\n'],
 ['ir','ir','Backspace','A\n\nB\nC\n'],['sv','sv','Backspace','A\n\nB\nC\n'],
].filter(c=>!process.argv[2]||process.argv.slice(2).includes(c[0]))
let app,browser,ctx
const evidence=[]
try {
 await fs.mkdir(notes);for(const [id] of cases)await fs.writeFile(path.join(notes,id+'.md'),encode(pre+(id==='partial-caret'?'oldtail':id.startsWith('partial')?'oldTARGETtail':'TARGET')+post))
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}]; Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')});cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg';
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking','--disable-component-update','--disable-sync']});ctx=await browser.newContext({viewport:{width:1350,height:850}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:app.origin})
 for(const [id,m,key,payload,rich] of cases){
  const rec={id,m,key,version:browser.version(),errors:[]},p=await ctx.newPage(),file=path.join(notes,id+'.md');p.setDefaultTimeout(12000);p.on("pageerror",e=>rec.errors.push(e.message))
  try{
   const frame=()=>p.frames().find(f=>f.url().includes('/editor.html')), f=()=>p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   await p.addInitScript(()=>{window.paratrust=[];for(const t of ['paste','keydown','beforeinput'])window.addEventListener(t,e=>window.paratrust.push([t,e.key||e.inputType||'',e.isTrusted]),true)})
   rec.stage='navigate';await p.goto(app.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(id+'.md');await p.getByRole('option',{name:new RegExp('^'+id+'\\.md ')}).click();await p.waitForFunction(id=>document.title===id,id);await ready();
   const names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'};await p.getByRole('button',{name:names[m],exact:true}).click();await f().locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()
   for(const scope of [p,f()]){const permit=scope.getByRole('button',{name:'允许转换',exact:true});if(await permit.isVisible())await permit.click()}
   const paneSel=m==='sv'?'textarea.vditor-sv':'.vditor-'+m+'>.vditor-reset',pane=f().locator(paneSel+':visible')
   const point=async(s,side,span=false)=>{
    if(m==='sv'){await pane.focus();await pane.evaluate((e,[s,side,span])=>{const i=e.value.indexOf(s,e.value.indexOf('- KEEP')+6);if(i<0)throw Error('missing '+s);e.setSelectionRange(i+(side==='end'?s.length:0),i+(span||side==='end'?s.length:0))},[s,side,span]);return}
    const [x,y,x2,y2]=await pane.evaluate((e,[s,side,span])=>{const it=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);let n;while(n=it.nextNode()){const i=n.data.indexOf(s);if(i<0||n.parentElement.closest('h1,h2,li'))continue;const pos=end=>{const r=document.createRange(),offset=i+(end?s.length-1:0);r.setStart(n,offset);r.setEnd(n,offset+1);const b=r.getBoundingClientRect();return [b.x+b.width*(end?.9:.1),b.y+b.height/2]};return [...pos(side==='end'),...pos(true)]}throw Error('missing '+s)},[s,side,span])
    const host=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.move(host.x+x,host.y+y);await p.mouse.down();if(span)await p.mouse.move(host.x+x2,host.y+y2,{steps:8});await p.mouse.up();
   }
   const snap=()=>pane.evaluate(e=>e instanceof HTMLTextAreaElement?e.value:e.innerHTML)

   rec.stage='selection';if(id==='partial-caret')await point('old','end');else await point('TARGET','start',true)
   assert.equal(await pane.evaluate(e=>e instanceof HTMLTextAreaElement?e.value.slice(e.selectionStart,e.selectionEnd):getSelection().toString()),id==='partial-caret'?'':'TARGET')
   if(rich) await p.evaluate(s=>navigator.clipboard.write([new ClipboardItem({'text/plain':new Blob([s],{type:'text/plain'}),'text/html':new Blob(['<p>A</p><p>B<br>C</p>'],{type:'text/html'})})]),payload)
   else await p.evaluate(s=>navigator.clipboard.writeText(s),payload)
   rec.stage='paste';await p.keyboard.press('Control+v');await p.waitForTimeout(270);rec.pasteDOM=await snap()
   if(id.startsWith('partial')){rec.pasteCaret=await pane.evaluate(e=>{const s=getSelection(),r=s.getRangeAt(0),p=(s.anchorNode.nodeType===1?s.anchorNode:s.anchorNode.parentElement).closest('p');const a=document.createRange();a.selectNodeContents(p);a.setStart(r.endContainer,r.endOffset);return {after:a.toString(),collapsed:s.isCollapsed};});assert.deepEqual(rec.pasteCaret,{after:'tail',collapsed:true},'caret not just before retained suffix')}
   // Save before and after, and verify undo/redo via bytes, not textContent.
   const save=async()=>{await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok(),{timeout:5000}),p.keyboard.press('Control+s')]);return fs.readFile(file)}
   rec.stage='save-paste';let pasted=await save();rec.pasted=pasted.toString('utf8');assert.deepEqual(pasted,encode(pre+(id.startsWith('partial')?'old':'')+(m==='sv'?payload:payload.trimEnd())+(id.startsWith('partial')?'tail':'')+post),'paste bytes before deletion differ')
   const lines=payload.trimEnd().split('\n');
   if(id==='soft')await point('C','start');
   else if(id==='blank'){
    await point('B','start');await p.keyboard.press('Enter');await p.waitForTimeout(220);pasted=await save();rec.withEmpty=pasted.toString('utf8');
    const empty=pane.locator(':scope > p').filter({hasText:/^[\s\u200b]*$/}).first();await empty.click({position:{x:2,y:3}})
   }else await point(key==='Backspace'?lines[2]:lines[0],key==='Backspace'?'start':'end');rec.caret=await pane.evaluate(e=>e instanceof HTMLTextAreaElement?e.selectionStart:[getSelection().anchorNode.textContent,getSelection().anchorOffset])
   rec.stage='delete';await p.keyboard.press(key);await p.waitForTimeout(240);rec.editDOM=await snap();const edited=await save();rec.actual=edited.toString('utf8');rec.keys=await frame().evaluate(()=>window.paratrust)
   const expect=Buffer.from(id==='blank'?rec.pasted:id==='soft'?rec.pasted.replace('B\r\nC','BC'):rec.pasted.replace(lines[0]+'\r\n\r\n'+lines[2],lines[0]+(id==='normal'?'':'\r\n')+lines[2]));assert.deepEqual(edited,expect,'blank line moved, removed too much, or neighbors changed')
   rec.stage='undo';await p.keyboard.press('Control+z');await p.waitForTimeout(225);assert.deepEqual(await save(),pasted)
   rec.stage='redo';await p.keyboard.press('Control+y');await p.waitForTimeout(225);assert.deepEqual(await save(),edited)
   rec.stage='reopen';await p.reload();await ready();assert.deepEqual(await fs.readFile(file),edited);assert.ok(rec.keys.some(([t,k,tr])=>t==='paste'&&tr));assert.ok(rec.keys.some(([t,k,tr])=>t==='keydown'&&k===key&&tr))
   assert.deepEqual(rec.errors,[]);rec.stage='done';rec.pass=true
  }catch(e){rec.error=e.message.split('\n').slice(0,2).join(' ');rec.failureTitle=await p.title().catch(()=>null);rec.failureUrl=new URL(p.url()).pathname;rec.failureMain=await p.locator('body').innerText().then(t=>t.slice(0,1700)).catch(()=>null);process.exitCode=1}
  finally{await p.close();evidence.push(rec);console.log(id,rec.pass||rec.error,JSON.stringify(rec.actual)||'')}
 }
}finally{await ctx?.close();await browser?.close();await app?.close();if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(evidence,null,2));if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('localmd-parabreak-'))await fs.rm(root,{recursive:true,force:true})}
