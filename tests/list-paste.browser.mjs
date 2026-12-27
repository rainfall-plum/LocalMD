// Real clipboard Ctrl+V, disk saves, optional undo/redo/reopen. Synthetic BOM/CRLF fixtures only.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const prefix='BeforeGuard\n\n',suffix='\n\nAfterGuard\n'
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const decode=b=>b.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n')
const rows='- 第一项甲\n- 第二项乙\n- 第三项丙', ord='1. 第一项甲\n2. 第二项乙\n3. 第三项丙', tasks='- [ ] 第一项甲\n- [x] 第二项乙\n- [ ] 第三项丙';
const cases=[
 ['empty-doc','',rows],['long-doc','LEFTXRIGHT',rows],['pasted-quotes','X','- > One\n- > Two'],['bold-neighbor','**KeepBold** LEFTXRIGHT',rows],['replace','X',rows],['replace-rich','X',rows,true],['mid','LEFTXRIGHT',rows],['begin','XRIGHT',rows],['end','LEFTX',rows],['replace-ol','X',ord],['end-ol','LEFTX',ord],['mid-tasks','LEFTXRIGHT',tasks],['mid-bom','LEFTXRIGHT','\ufeff'+rows.replaceAll('\n','\r\n')],['unordered-plus','X','+ 第一项甲\n+ 第二项乙\n+ 第三项丙'],['mixed','X','- 第一项甲\n1. 第二项乙\n2. 第三项丙'],['nested','X','- 第一项甲\n  1. 第二项乙\n  2. 第三项丙'],['quote','> X',rows],['li','- X',rows],['heading','## X',rows],['codeblock','~~~text\nX\n~~~',rows],['inline','BEFORE '+String.fromCharCode(96)+'X'+String.fromCharCode(96)+' AFTER',rows],['table','| A | B |\n| --- | --- |\n| X | SAFE |',rows],['caret','LEFTXRIGHT',rows],['blank-after-enter','X',rows],['large','LEFTXRIGHT',Array.from({length:80},(_,i)=>'- 列表'+String(i).padStart(3,'0')).join('\n')]
].map(([id,body,paste,rich])=>({id,body,paste,rich,text:'X',offset:0,keys:[]}))
const guardBefore=c=>c.id==='empty-doc'?'':prefix
const guardAfter=c=>c.id==='empty-doc'?'':c.id==='long-doc'?'\n\n'+Array.from({length:375},(_,i)=>'GUARD_'+i+' 正文'.repeat(80)).join('\n\n')+suffix:suffix
const viewports={width:1366,height:900}, report={cases:[],errors:[],external:[]}
const chosen=(process.env.CASES||'').split(',').filter(Boolean)
const modes=(process.env.MODES||'wysiwyg,ir,sv').split(',')
const evidence=process.env.QA_EVIDENCE, dir=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-smart-lists-')),notes=path.join(dir,'notes')
const selected=cases.filter(c=>!chosen.length||chosen.includes(c.id))
let svc,browser,ctx
try{
 await fs.mkdir(notes)
 for(const m of modes)for(const c of selected)await fs.writeFile(path.join(notes,'q-'+m+'-'+c.id+'.md'),bytes(guardBefore(c)+c.body+guardAfter(c)))
 await fs.writeFile(path.join(notes,'000-start.md'),bytes('Bootstrap file\n'))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}]; Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')}); cfg.lan.sharesFile=path.join(dir,'shares.yaml'); cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:viewports});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin});await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true');else{window.pl=[];addEventListener('paste',e=>window.pl.push(e.isTrusted),true);window.klog=[];addEventListener('keydown',e=>window.klog.push([e.key,e.isTrusted]),true)}})
 const bootstrap=await ctx.newPage();await bootstrap.goto(svc.ticket());await bootstrap.waitForFunction(()=>document.querySelector('.lmd-editor')||document.querySelector('.sidebar'));const docs=await bootstrap.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('Catalog '+r.status);return (await r.json()).docs});await bootstrap.close();
 for(const m of modes)for(const c of selected){
  const p=await ctx.newPage(), title='q-'+m+'-'+c.id,file=path.join(notes,title+'.md'), raw=guardBefore(c)+c.body+guardAfter(c), rec={id:c.id,mode:m};report.cases.push(rec);p.on('pageerror',e=>report.errors.push(title+': '+e.message));p.setDefaultTimeout(7500)
  try{
   const id=docs.find(d=>d.path===title+'.md')?.docId;assert(id,'missing fixture row');const url=new URL(svc.origin);url.searchParams.set('doc',id);await p.goto(url.href);await p.waitForFunction(t=>document.title===t,title,{timeout:6000})
   await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();if(m!=='wysiwyg')await p.getByRole('button',{name:names[m],exact:true}).click()
   const f=p.frameLocator('iframe.lmd-editor'), iframe=()=>p.frames().find(fr=>fr.url().includes('/editor.html'))
   await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const scope=f.locator(m==='sv'?'textarea.vditor-sv:visible':'.vditor-'+m+' > .vditor-reset:visible')
   if(c.id==='empty-doc'){await scope.click()}else if(m==='sv'){await scope.click();await scope.evaluate((e,[t,o])=>{const i=e.value.indexOf(t);if(i<0)throw Error('missing');e.setSelectionRange(i+o,i+o)},[c.text,c.offset])}
   else {
    const xy=await scope.evaluate((e,[t,o])=>{const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){let i=n.data.indexOf(t);if(i<0)continue;const r=document.createRange(),j=i+o,left=o<t.length;r.setStart(n,left?j:j-1);r.setEnd(n,left?j+1:j);let b=r.getBoundingClientRect();if(b.width>0&&b.height>0)return [left?b.left+.1:b.right-.1,b.top+b.height*.5]}throw Error('missing visible token '+t)},[c.text,c.offset]);const box=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(box.x+xy[0],box.y+xy[1]);
   }
   const getPos=()=>iframe().evaluate(()=>{if(document.activeElement instanceof HTMLTextAreaElement){const e=document.activeElement;return [e.value.slice(Math.max(0,e.selectionStart-12),e.selectionStart),e.value.slice(e.selectionEnd,e.selectionEnd+12)]}const s=getSelection(),n=s.anchorNode;return [n?.textContent?.slice(0,s.anchorOffset).replaceAll('\u200b',''),n?.textContent?.slice(s.anchorOffset).replaceAll('\u200b',''),s.isCollapsed,n?.parentElement?.tagName]})
   rec.before=await getPos();assert(await scope.evaluate(e=>e.isContentEditable || (e instanceof HTMLTextAreaElement&&!e.readOnly)),'fixture not editable');if(process.env.LIST_DEBUG)rec.beforeDom=await scope.evaluate(e=>e.innerHTML)
   if(c.id==='blank-after-enter'){await p.keyboard.press('End');await p.keyboard.press('Enter');await p.waitForTimeout(200)}
   if(!['caret','blank-after-enter','empty-doc'].includes(c.id))await p.keyboard.press('Shift+ArrowRight');rec.selected=await iframe().evaluate(()=>document.activeElement instanceof HTMLTextAreaElement?document.activeElement.value.slice(document.activeElement.selectionStart,document.activeElement.selectionEnd):getSelection().toString());assert.equal(rec.selected,['caret','blank-after-enter','empty-doc'].includes(c.id)?'':'X','starting selection')
   if(c.rich)await p.evaluate(async text=>navigator.clipboard.write([new ClipboardItem({'text/plain':new Blob([text],{type:'text/plain'}),'text/html':new Blob(['<p>'+text+'</p>'],{type:'text/html'})})]),c.paste);else await p.evaluate(text=>navigator.clipboard.writeText(text),c.paste);
   const start=performance.now();await p.keyboard.press('Control+v');rec.keyMs=Math.round(performance.now()-start);await p.waitForTimeout(300);rec.trusted=await iframe().evaluate(()=>window.pl);assert(rec.trusted.includes(true))
   const rendered=f.locator(m==='sv'?'.vditor-preview > .vditor-reset':'.vditor-'+m+' > .vditor-reset:visible');rec.list=await rendered.evaluate(el=>[...el.querySelectorAll('li')].map(li=>[li.parentElement.tagName,li.textContent.trim().slice(0,100)]));
   // A slow response is not a successful save, nor proof that Ctrl+Z
   // failed. Correlate the actual key with this document's exact request,
   // wait for the durable HTTP confirmation and only then read file bytes.
   // The fixture's finite timeout is not a product latency assertion.
   rec.saveReceipts=[]
   const contentUrl=svc.origin+'/api/docs/'+encodeURIComponent(id)+'/content'
   const isContent=q=>q.method()==='PUT'&&q.url()===contentUrl
   const save=async(label,expected)=>{
    const start=performance.now(),receipt={label};rec.saveReceipts.push(receipt)
    const elapsed=()=>Math.round(performance.now()-start)
    const [request,response]=await Promise.all([
     p.waitForRequest(isContent,{timeout:12000}).then(q=>{receipt.requestMs=elapsed();return q}),
     p.waitForResponse(r=>isContent(r.request()),{timeout:12000}).then(r=>{receipt.responseMs=elapsed();receipt.status=r.status();return r}),
     p.keyboard.press('Control+s')
    ])
    assert.equal(response.request(),request,label+' receipt must match this key request')
    const submitted=request.postDataJSON().text
    assert.equal(typeof submitted,'string',label+' save body')
    receipt.textBytes=Buffer.byteLength(submitted);receipt.textSha256=createHash('sha256').update(submitted).digest('hex')
    assert.equal(response.status(),200,label+' save status')
    assert.equal(await response.finished(),null,label+' save response completion')
    receipt.finishedMs=elapsed()
    assert.ok(expected(submitted),label+' unexpected requested Markdown')
    const b=await fs.readFile(file),t=decode(b)
    assert.equal(t,submitted,label+' disk text must equal confirmed request')
    assert.deepEqual(b,c.id==='empty-doc'?Buffer.from('\ufeff'+t):bytes(t),'BOM and original EOL convention on disk')
    receipt.diskMs=elapsed()
    return t
   }
   rec.disk=await save('paste',text=>text!==raw&&text.startsWith(guardBefore(c))&&text.endsWith(guardAfter(c)));rec.keys=await iframe().evaluate(()=>window.klog);assert(rec.keys.some(a=>a[1]));assert(rec.disk.startsWith(guardBefore(c))&&rec.disk.endsWith(guardAfter(c)),'untouched outer text changed')
   rec.sourceBytes=bytes(raw).length;rec.body=rec.disk.slice(guardBefore(c).length,rec.disk.length-guardAfter(c).length)
   if(!process.env.OBSERVE){
    const normalized=c.paste.replace(/\r\n?/g,'\n'), payload=normalized.replace(/^\ufeff/,'')
    if(m==='sv')assert.equal(rec.body,c.id==='empty-doc'?normalized:c.id==='caret'?'LEFT'+normalized+'XRIGHT':c.id==='blank-after-enter'?'X\n'+normalized:c.body.replace('X',normalized),'source mode must insert unmodified text')
    else if(c.id==='inline'){assert.equal(rec.list.length,0);assert.equal(rec.body,'BEFORE '+String.fromCharCode(96)+rows.replaceAll('\n',' ')+String.fromCharCode(96)+' AFTER')}
    else if(c.id==='codeblock'){assert.equal(rec.list.length,0);assert.equal(rec.body.split('\n').slice(1,-1).join('\n'),rows)}
    else if(c.id==='table'){assert.equal(rec.list.length,0);assert(rec.body.includes(rows.replaceAll('\n','<br />'))&&rec.body.includes('SAFE'))}
    else{
      assert.equal(rec.list.length,c.id==='pasted-quotes'?2:c.id==='large'?80:3,'rendered LI count, including first item')
      if(c.id==='pasted-quotes')assert.equal(await rendered.locator('li blockquote').count(),2,'external Markdown blockquotes retain their meaning')
      const expected=c.id==='pasted-quotes'?'- > One\n  >\n- > Two\n  >':c.id==='empty-doc'?payload:c.id==='caret'?['LEFT',payload,'XRIGHT'].join('\n\n'):c.id==='blank-after-enter'?'X\n\n'+payload:c.id==='mixed'?'- 第一项甲\n\n1. 第二项乙\n2. 第三项丙':c.id==='quote'?payload.replace(/^/gm,'> '):['li','heading'].includes(c.id)?payload:
        [c.body.split('X')[0],payload,c.body.split('X')[1]].filter(Boolean).join('\n\n')
      const canon=t=>t.replace(/^( *[-*+] \[)X(\] )/gm,'$1x$2').replace(/^( *)[+*] /gm,'$1- ');assert.equal(canon(rec.body),canon(expected),'pasted Markdown, both neighbors and list structure on disk')
    }
   }
   if(process.env.DEEP!=='0' && rec.disk!==raw && c.id!=='blank-after-enter'){await p.keyboard.press('Control+z');await p.waitForTimeout(220);const undone=await save('undo',text=>m!=='sv'&&c.id==='codeblock'?text.replaceAll('~~~',String.fromCharCode(96).repeat(3))===raw.replaceAll('~~~',String.fromCharCode(96).repeat(3)):c.id==='empty-doc'?text.trim()==='':text===raw);if(m!=='sv'&&c.id==='codeblock')assert.equal(undone.replaceAll('~~~',String.fromCharCode(96).repeat(3)),raw.replaceAll('~~~',String.fromCharCode(96).repeat(3)),'undo fenced marker conversion');else if(c.id==='empty-doc')assert.equal(undone.trim(),'','undo empty');else assert.equal(undone,raw,'undo bytes');await p.keyboard.press('Control+y');await p.waitForTimeout(220);assert.equal(await save('redo',text=>text===rec.disk),rec.disk,'redo bytes');await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await p.getByRole('button',{name:names.sv,exact:true}).click();const ta=p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible');await ta.waitFor();assert.equal(await ta.inputValue(),rec.disk,'reopen');rec.history=true}
   rec.pass=true;if(c.id==='long-doc'){rec.savedBytes=bytes(rec.disk).length;delete rec.disk}
  }catch(e){rec.host=await p.locator('body').innerText().then(t=>t.slice(-500)).catch(()=>null);rec.error=String(e.message).slice(0,350);rec.actual=decode(await fs.readFile(file))}
  finally{await p.close();console.log(title,rec.pass?'PASS':JSON.stringify([rec.body,rec.error]));if(evidence)await fs.writeFile(evidence,JSON.stringify(report,null,2))}
 }
}finally{await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await svc?.close().catch(()=>{});await fs.rm(dir,{recursive:true,force:true});if(evidence)await fs.writeFile(evidence,JSON.stringify(report,null,2))}
assert.equal(report.errors.length,0,report.errors.join(';'));assert.equal(report.external.length,0);assert(report.cases.every(x=>x.pass),'list expectations failed')
