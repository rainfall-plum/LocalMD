// Production isolated editor, trusted keys; state/flush via its public MessagePort contract.
import {chromium} from 'playwright'
import {readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {cases,rawSource} from './smart-lists-cases.mjs'
const modeList=(process.env.MODES||'wysiwyg,ir,sv').split(','), chosen=(process.env.CASES||'').split(',').filter(Boolean)
const browser=await chromium.launch({executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||undefined,channel:process.env.LOCALMD_BROWSER_EXECUTABLE?undefined:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']})
let report={browser:browser.version(),cases:[],errors:[]}
try{
const p=await browser.newPage({viewport:{width:1300,height:800}}),html=await readFile((process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web')+'/editor.html','utf8'),origin='http://127.0.0.1:17680'
p.on('pageerror',e=>report.errors.push(e.message));p.setDefaultTimeout(5000)
await p.route('**/*',r=>{if(r.request().url()===origin+'/')return r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});if(r.request().url()===origin+'/editor.html')return r.fulfill({contentType:'text/html',body:html});report.errors.push('Unexpected '+r.request().url());return r.abort()})
await p.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
await p.addInitScript(()=>{window.keys=[];window.trustedPastes=[];document.addEventListener('keydown',e=>window.keys.push([e.key,e.isTrusted]),true);window.addEventListener('paste',e=>window.trustedPastes.push({trusted:e.isTrusted,text:e.clipboardData?.getData('text/plain')}),true)})
await p.goto(origin)
await p.evaluate(()=>{let frame=document.createElement('iframe');frame.sandbox='allow-scripts';frame.style.cssText='border:0;width:1200px;height:740px';frame.src='/editor.html';const ch=new MessageChannel;window.msg=[];window.post=(m)=>ch.port1.postMessage(m);ch.port1.onmessage=e=>window.msg.push(e.data);frame.onload=()=>frame.contentWindow.postMessage({type:'connect',challenge:'lists'},'*',[ch.port2]);document.body.append(frame)})
await p.waitForFunction(()=>msg.some(x=>x.challenge==='lists'));let owner=p.frames().find(f=>f.url().endsWith('editor.html'))
const set=async(mode,value)=>{await p.evaluate(data=>{msg.length=0;post(data)},{type:'state',mode,value,readOnly:false,allowMarkdownConversion:true});await p.waitForFunction(()=>msg.some(m=>m.type==='ready'))}
const norm=s=>s.replace(/^( *[-*+] \[)X(\] )/gm,'$1x$2').replace(/^( *)(?:\*|\+) /gm,'$1- ').replace(/^( *)(\d+)[.)] /gm,'$1$2. ')
const suffix='\n\nAfterGuard\n'
for(const mode of modeList)for(const c of cases.filter(c=>!chosen.length||chosen.includes(c.id))){
if(mode==='sv'&&c.richOnly)continue
if(mode==='sv' && c.keys.includes('Tab') || mode==='sv' && c.keys.includes('Shift+Tab'))continue
const prefix='BeforeGuard '+mode+' '+c.id+'\n\n',raw=prefix+c.body+suffix,rec={mode,id:c.id};report.cases.push(rec)
try{
await set(mode,raw);const el=owner.locator(mode==='sv'?'textarea.vditor-sv':'.vditor-'+mode+' > .vditor-reset');await el.waitFor({state:'visible'});if(c.close)await owner.getByRole('button',{name:'折叠：'+c.close,exact:true}).click()
// Position fixture selection without modifying editor content; actual trusted keys/typing and browser selection/newlines are native.
const place=async(text,offset)=>el.evaluate((e,[text,o])=>{e.focus();if(e.tagName==='TEXTAREA'){let i=e.value.indexOf(text);e.setSelectionRange(i+o,i+o);return}let walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=walk.nextNode();n;n=walk.nextNode()){let i=n.data.indexOf(text);if(i<0)continue;let r=document.createRange();r.setStart(n,i+o);r.collapse(true);let s=getSelection();s.removeAllRanges();s.addRange(r);return}throw Error('missing token')},[text,offset])
await place(c.text,c.offset);await owner.evaluate(()=>window.keys=[])
if(process.env.LIST_DEBUG)rec.before=await el.evaluate(e=>e.innerHTML)
for(const k of c.keys){if(k.startsWith('at:')){const [,t,o]=k.split(':');await place(t,Number(o)||0)}else if(k.startsWith('tool:')){const tool=owner.locator(`button[data-type="${k.slice(5)}"]`);if(!await tool.isVisible())await owner.getByRole('button',{name:'更多格式',exact:true}).click();await tool.click()}else if(k.startsWith('type:'))await p.keyboard.type(k.slice(5));else if(k.startsWith('insert:'))await p.keyboard.insertText(k.slice(7));else if(k.startsWith('paste:')){
 const value=k.slice(6);
 await p.evaluate(text=>navigator.clipboard.writeText(text),value);
 assert.equal(await p.evaluate(()=>navigator.clipboard.readText()),value,'clipboard fixture contains exact source');
 const before=await owner.evaluate(()=>trustedPastes.length);
 await p.keyboard.press('Control+v');
 await owner.waitForFunction(n=>trustedPastes.length===n+1,before);
 rec.trustedPaste=await owner.evaluate(()=>trustedPastes.at(-1));
 assert.equal(rec.trustedPaste.trusted,true,'trusted native paste');assert.equal(rec.trustedPaste.text,value,'native clipboard payload');
}else await p.keyboard.press(k)}
if(c.close){const visible=await owner.evaluate(()=>{let s=getSelection();return !!s.anchorNode?.parentElement?.getClientRects().length&&s.anchorNode.parentElement?.closest('[data-lmd-fold="closed"]')===null});assert(visible,'caret must stay visible after indenting into a closed fold')}
if(process.env.LIST_DEBUG)rec.after=await el.evaluate(e=>e.innerHTML)
const flush=async()=>{await p.evaluate(()=>{window.n=msg.filter(x=>x.type==='save').length});await p.keyboard.press('Control+s');await p.waitForFunction(()=>msg.filter(x=>x.type==='save').length>window.n,null,{timeout:1500});return await p.evaluate(()=>msg.filter(x=>x.type==='change').at(-1)?.value)??raw}
const result=await flush();rec.raw=result;rec.keys=await owner.evaluate(()=>keys);assert(rec.keys.every(k=>k[1]),'all keydown events must be trusted');assert(result.startsWith(prefix)&&result.endsWith(suffix),'outside text changed');rec.body=result.slice(prefix.length,-suffix.length)
if(mode==='sv')assert.equal(rec.body,rawSource(c));
else{if(c.expect!==null)assert.equal(norm(rec.body),norm(c.expect));else{assert.match(rec.body,/ALPHA[\s\S]*\n[\s\S]*BRAVO/);assert.equal(rec.body.match(/^ *([-*+]|\d+[.)]) /gm)?.length,1)}}
if(c.undo&&mode!=='sv'){await p.keyboard.press('Control+z');await p.waitForTimeout(70);rec.undo=await flush();assert.equal(norm(rec.undo),norm(raw),'undo mismatch');await p.keyboard.press('Control+y');await p.waitForTimeout(70);rec.redo=await flush();assert.equal(norm(rec.redo),norm(result),'redo mismatch')}
rec.pass=true
}catch(e){rec.error=String(e.message).slice(0,320)}
console.log(mode,c.id,rec.pass?'OK':rec.error)
if(process.env.QA_EVIDENCE)await writeFile(process.env.QA_EVIDENCE,JSON.stringify(report,null,2))
}
}finally{await browser.close()}
if(report.errors.length||report.cases.some(x=>!x.pass))process.exitCode=1
