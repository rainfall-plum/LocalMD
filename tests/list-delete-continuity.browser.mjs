// Physical keyboard/pointer on unique temporary files, database and headless Chrome profile.
// Surviving item labels, list parent/order/style, exact save and reopen are checked separately.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const cases=[
 ['alpha','wysiwyg','erase'],['roman','ir','erase'],['decimal','wysiwyg','erase'],['ul','ir','erase'],['task','wysiwyg','erase'],
 ['alpha','wysiwyg','button'],['roman','ir','range'],['task','ir','range'],['decimal','sv','source'],
 ['ul','wysiwyg','buttonFirst'],['alpha','wysiwyg','buttonLast'],['alpha','wysiwyg','merge']
]
const root=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-list-delete-')),notes=path.join(root,'notes')
const mark={alpha:'<!-- localmd:ol:a -->',roman:'<!-- localmd:ol:i -->',decimal:'',ul:'',task:''}
function body(kind){const numbered=['alpha','roman','decimal'].includes(kind),nested=!!mark[kind],indent=nested?'   ':''
 const lines=['FIRST','SECOND','THIRD'].map((x,i)=>indent+(numbered?(i+1)+'. ':kind==='task'?'- ['+(i===2?'X':' ')+'] ':'- ')+x+(i===0?mark[kind]:''))
 return 'BEFORE\n\n'+(nested?'1. PARENT\n':'')+lines.join('\n')+(nested?'\n2. OTHER':'')+'\n\nAFTER\n'}
let svc,browser;const result=[],errors=[]
try{
 await fs.mkdir(notes);for(const [kind,mode,cmd] of cases)await fs.writeFile(path.join(notes,[kind,mode,cmd].join('-')+'.md'),body(kind))
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',access:'edit',path:notes}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')});cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual'
 const sock=net.createServer();await new Promise(r=>sock.listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port});browser=await chromium.launch({channel:'chrome',headless:true})
 console.log('Chrome '+browser.version())
 for(const [kind,mode,cmd] of cases){const id=[kind,mode,cmd].join('-');if(process.env.QA_LIST_DELETE&&!new RegExp(process.env.QA_LIST_DELETE).test(id))continue
 const ctx=await browser.newContext({viewport:{width:1366,height:768}}),file=path.join(notes,id+'.md')
 try{await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>r.abort())
 await ctx.addInitScript(()=>{if(self===top){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');localStorage.setItem('localmd.ui.startup','"blank"')}})
 const p=await ctx.newPage(),f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 p.setDefaultTimeout(4500);p.on('pageerror',e=>errors.push(e.message))
 const choose=async()=>{await p.getByRole('button',{name:labels[mode],exact:true}).click();await f.locator('html[data-mode='+mode+']').waitFor({state:'attached'});await ready()}
 await p.goto(svc.ticket());await p.locator('.workspace-shell').waitFor();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(id+'.md');await p.getByRole('option').filter({hasText:id+'.md'}).first().click();await p.waitForFunction(id=>document.title===id,id);await ready();await choose()
 const pane=f.locator(mode==='sv'?'.vditor-preview > .vditor-reset:visible':'.vditor-'+mode+' > .vditor-reset:visible')
 const snap=()=>pane.evaluate((e,nested)=>[...e.querySelectorAll(nested?'li > ol':':scope > ol,:scope > ul')].map(l=>({style:getComputedStyle(l).listStyleType,tag:l.tagName,start:Number(l.getAttribute('start')??1),labels:[...l.children].map(li=>li.textContent.replaceAll('\u200b','').trim()),checks:[...l.querySelectorAll('input[type=checkbox]')].map(n=>n.checked)})),!!mark[kind])
 await pane.getByText('THIRD',{exact:true}).last().waitFor();const original=await snap();assert.deepEqual(original.map(l=>l.labels),[['FIRST','SECOND','THIRD']])
 const label=cmd==='buttonFirst'?'FIRST':cmd==='buttonLast'?'THIRD':'SECOND'
 const expected=cmd==='merge'?['FIRSTSECOND','THIRD']:original[0].labels.filter(l=>l!==label)
 if(mode==='sv'){const area=f.locator('textarea.vditor-sv');await area.click();await p.keyboard.press('Control+Home')
 for(let n=0;n<3;n++)await p.keyboard.press('ArrowDown')
 await p.keyboard.press('Home');await p.keyboard.press('Shift+ArrowDown');await p.keyboard.press('Delete')
 }else{
 // Click the first glyph inside the actual label instead of the list-item centre (which can contain children).
 const target=pane.getByText(label,{exact:true}).last();await target.waitFor();const fr=await p.locator('iframe.lmd-editor').boundingBox()
 const point=await target.evaluate((el,label)=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){const i=n.data.indexOf(label);if(i>=0){const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);const b=r.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]}}throw Error('missing glyph')},label)
 await p.mouse.click(fr.x+point[0],fr.y+point[1])
 if(cmd==='erase'){await p.keyboard.press('End');await p.keyboard.press('Shift+Home');await p.keyboard.press('Backspace');await p.keyboard.press('Backspace')}
 else if(cmd.startsWith('button'))await f.locator('.vditor-wysiwyg [data-type=remove]:visible').click()
 else if(cmd==='range'){await p.keyboard.press('Home');await p.keyboard.press('Shift+ArrowDown');await p.keyboard.press('Delete')}
 else if(cmd==='merge'){await p.keyboard.press('Home');await p.keyboard.press('Backspace')}
 }
 const read=async()=>{const evt=p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content'),{timeout:4500});await p.keyboard.press('Control+s');const r=await evt;await r.finished();assert.equal(r.status(),200);return fs.readFile(file,'utf8')}
 const disk=await read();if(mode==='sv')await pane.getByText('THIRD',{exact:true}).waitFor()
 const after=await snap();
 assert.deepEqual(after.map(l=>l.labels),[expected]);assert.equal(after[0].style,original[0].style);assert.equal(after[0].start,1)
 if(kind==='task')assert.deepEqual(after[0].checks,[false,true])
 assert(disk.includes('BEFORE')&&disk.includes('AFTER'));for(const s of expected)assert.equal(disk.split(s).length,2)
 if(cmd!=='merge')assert(!disk.includes(label))
 if(mark[kind])assert.equal(disk.split(mark[kind]).length,2)
 if(id==='alpha-wysiwyg-erase'||id==='task-ir-range'){
  // Native rich undo can group the two successive Backspaces or replay the
  // empty label first. In either case the deleted slot and checked tail return.
  const waitForState=async(matches)=>{const until=Date.now()+3000;let state;do{state=await snap();if(matches(state))return state;await p.waitForTimeout(50)}while(Date.now()<until);assert.fail('unexpected history state: '+JSON.stringify(state))}
  await p.keyboard.press('Control+z');const undo=await waitForState(s=>s.length===1&&s[0].labels.length===3)
  assert.equal(undo[0].labels[0],'FIRST');assert.equal(undo[0].labels[2],'THIRD');assert.equal(undo[0].style,original[0].style)
  if(kind==='task')assert.deepEqual(undo,original)
  await p.keyboard.press('Control+y');assert.deepEqual(await waitForState(s=>s.length===1&&s[0].labels.length===2),after)
  assert.equal(await fs.readFile(file,'utf8'),disk)
 }
 await p.reload();await ready();await choose();await pane.getByText(expected[0],{exact:true}).last().waitFor();assert.deepEqual(await snap(),after)
 result.push({id,pass:true})
 }catch(e){console.log(id,String(e.message));result.push({id,error:String(e.message).slice(0,300)})}finally{await ctx.close()}
 }
 console.log(JSON.stringify({result,errors}));assert(!errors.length);assert(result.length&&result.every(x=>x.pass))
}finally{await browser?.close();await svc?.close();await fs.rm(root,{recursive:true,force:true})}
