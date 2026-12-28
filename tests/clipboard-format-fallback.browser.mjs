// Clipboard format arbitration exercised through actual LocalMD in Chrome.
// Custom MIME cases require a synthetic DataTransfer (Chrome does not let a
// webpage write arbitrary system MIME types). Windows native cases write
// ONLY generated fixtures to the OS clipboard and send trusted Ctrl+V.
// Run after build: node tests/clipboard-format-fallback.browser.mjs [case]
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {chromium} from 'playwright'
import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const exec=promisify(execFile),base=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-clipboard-formats-')),notes=path.join(base,'notes'),images=path.join(base,'images')
const modes={wys:'所见即所得',ir:'即时渲染',sv:'分屏预览'},args=process.argv.slice(2)
const kinds=['partial-rtf','unmatched','unmatched-cancel','image-only-text','empty-html','bad-file-text','table-html','markdown-only','uri-only','supplement-race','preview-limit','supplement-switch',...(process.platform==='win32'?['windows-html-bitmap','windows-text-bitmap']:[])]
const shapes=[[13,7],[7,11],[9,5]],colors=['2389d1','c34836','328746'];let app,browser
const source='BEFORE\n\nTARGET\n\nAFTER\n'
const img=(src,alt)=>'<img src="'+src+'" alt="'+alt+'">'
const contentOf=async f=>(await fs.readFile(f,'utf8')).replace(/\r\n/g,'\n')
const rtfImage=buf=>'{\\pict\\pngblip '+buf.toString('hex')+'}'
const wait=async (read,test,label)=>{for(let i=0;i<120;i++){const value=await read();if(test(value))return value;await new Promise(r=>setTimeout(r,40))}assert.fail(label)}
try{
 await fs.mkdir(notes)
 const pics=await Promise.all(colors.map((c,i)=>sharp({create:{width:shapes[i][0],height:shapes[i][1],channels:3,background:'#'+c}}).png().toBuffer()))
 const picPaths=await Promise.all(pics.map(async(b,i)=>{const f=path.join(base,'photo-'+i+'.png');await fs.writeFile(f,b);return f}))
 const big=await sharp({create:{width:1800,height:1600,channels:3,background:'#1255af'}}).png().toBuffer()
 const data=i=>'data:image/png;base64,'+pics[i].toString('base64')
 const nativeScript=path.join(base,'write-synthetic-clipboard.ps1'),nativeJson=path.join(base,'sample.json')
 // CF_HTML offsets are byte counts, not UTF-16 indices.
 const cfHtml=fragment=>{
   const start='<html><body><!--StartFragment-->',end='<!--EndFragment--></body></html>'
   const header=(a,b,c,d)=>'Version:1.0\r\nStartHTML:'+String(a).padStart(10,'0')+'\r\nEndHTML:'+String(b).padStart(10,'0')+'\r\nStartFragment:'+String(c).padStart(10,'0')+'\r\nEndFragment:'+String(d).padStart(10,'0')+'\r\n'
   const a=Buffer.byteLength(header(0,0,0,0)),c=a+Buffer.byteLength(start),d=c+Buffer.byteLength(fragment),b=d+Buffer.byteLength(end)
   return header(a,b,c,d)+start+fragment+end
 }
 if(process.platform==='win32')await fs.writeFile(nativeScript,[
  'param([string]$Sample)',
  '$ErrorActionPreference="Stop"',
  'Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing',
  '$s=Get-Content -LiteralPath $Sample -Raw -Encoding UTF8 | ConvertFrom-Json',
  '$d=New-Object System.Windows.Forms.DataObject',
  '$d.SetData([System.Windows.Forms.DataFormats]::UnicodeText,$false,[string]$s.plain)',
  'if($s.html){$d.SetData([System.Windows.Forms.DataFormats]::Html,$false,[string]$s.html)}',
  'if($s.rtf){$d.SetData([System.Windows.Forms.DataFormats]::Rtf,$false,[string]$s.rtf)}',
  '$b=[System.Drawing.Bitmap]::new([string]$s.image)',
  '$m=[System.IO.MemoryStream]::new([System.IO.File]::ReadAllBytes([string]$s.image))',
  'try{$d.SetData([System.Windows.Forms.DataFormats]::Bitmap,$true,$b);$d.SetData("PNG",$false,$m);[System.Windows.Forms.Clipboard]::SetDataObject($d,$true,5,100)}finally{$m.Dispose();$b.Dispose()}'
 ].join('\r\n'))
 const nativeWrite=async(html,plain,rtf,i=0)=>{
   await fs.writeFile(nativeJson,JSON.stringify({html:html?cfHtml(html):'',plain,rtf,image:picPaths[i]}))
   await exec('powershell.exe',['-NoProfile','-NonInteractive','-STA','-File',nativeScript,nativeJson],{windowsHide:true,timeout:15000})
 }
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(base,'state'),imageDir:images});cfg.logging.enabled=false;cfg.lan.sharesFile=path.join(base,'shares.yaml');cfg.plantuml.enabled=false;cfg.save.mode='manual'
 const sock=net.createServer().listen(0,'127.0.0.1');await once(sock,'listening');cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
 for(const mode of Object.keys(modes))for(const id of kinds)await fs.writeFile(path.join(notes,mode+'-'+id+'.md'),source)
 app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
 const headed=process.env.LOCALMD_HEADED==='1'
 browser=await chromium.launch({channel:'chrome',headless:!headed,args:['--window-size=1280,900']})
 console.log('Chrome',browser.version(),headed?'headed':'headless')
 for(const mode of Object.keys(modes))for(const id of kinds){
  if(args.length&&!args.includes(mode)&&!args.includes(id)&&!args.includes(mode+'-'+id))continue
  const context=await browser.newContext({viewport:headed?null:undefined,permissions:['clipboard-read','clipboard-write']})
  try{
   const file=mode+'-'+id,f=path.join(notes,file+'.md'),p=await context.newPage(),errors=[],foreign=[],posts=[]
   p.setDefaultTimeout(10000)
   p.on('pageerror',e=>errors.push(e.message))
   p.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==app.origin)foreign.push(r.url());if(r.method()==='POST'&&r.url().endsWith('/images'))posts.push(r.url())})
   await p.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.startup','"blank"');else window.addEventListener('paste',e=>{window.pasteEvidence={trusted:e.isTrusted,types:[...e.clipboardData.types],files:[...e.clipboardData.files].map(x=>[x.type,x.size]),items:[...e.clipboardData.items].map(x=>[x.kind,x.type]),htmlImages:(e.clipboardData.getData('text/html').match(/<img[\s/>]/gi)||[]).length}},true)})
   await p.goto(app.ticket());await p.getByRole('button',{name:/搜索/}).first().waitFor();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(file+'.md');await p.getByRole('option').filter({has:p.getByText(file+'.md',{exact:true})}).first().click()
   const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   await p.waitForFunction(n=>document.title===n,file);await ready();if(mode!=='wys'){await p.getByRole('button',{name:modes[mode],exact:true}).click();await ready()}
   const frame=p.frameLocator('iframe.lmd-editor'),pane=frame.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+(mode==='wys'?'wysiwyg':'ir')+' > .vditor-reset:visible')
   await frame.locator(mode==='sv'?'#editor:not(.locked) textarea.vditor-sv:not([readonly]):visible':'#editor:not(.locked) .vditor-'+(mode==='wys'?'wysiwyg':'ir')+' > .vditor-reset[contenteditable=true]:visible').waitFor()
   await p.bringToFront();await pane.click({position:{x:28,y:16}});await pane.evaluate(el=>{el.focus();if(el instanceof HTMLTextAreaElement){const at=el.value.indexOf('TARGET');el.setSelectionRange(at,at+6)}else{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n;while(n=w.nextNode())if(n.data==='TARGET'){const r=new Range();r.selectNodeContents(n);getSelection().removeAllRanges();getSelection().addRange(r);return}throw Error('target not found')}})
   const view=()=>pane.evaluate(el=>el instanceof HTMLTextAreaElement?el.value:el.textContent)
   const initial=await view()
   const html=src=>'<p>FIRST '+img(src,'A')+' LAST</p>'
   const order=()=>frame.getByRole('dialog',{name:'选择图文顺序'})
   const supplement=()=>frame.getByRole('dialog',{name:'补全粘贴的图片'})
   const extras=()=>frame.getByRole('dialog',{name:'确认额外剪贴板内容'})
   const click=async(d,label)=>{await d.waitFor();assert.equal(posts.length,0,'no upload before user chooses');await d.getByRole('button',{name:label,exact:true}).click()}
   const synthetic=async(formats,files=[])=>pane.evaluate((el,{formats,files})=>{const dt=new DataTransfer();for(const [type,v] of Object.entries(formats))dt.setData(type,v);for(const {bytes,type,name} of files)dt.items.add(new File([new Uint8Array(bytes)],name,{type}));el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}))},{formats,files})
   const fileData=(i,type='')=>({bytes:[...pics[i]],type,name:'photo-'+i+'.png'})
   let pix=[],words=[],absent=[],cancel=false,osNative=false,switched=false,priorTrace
   switch(id){
    case 'partial-rtf':{
      await synthetic({'text/plain':'FIRST BETWEEN LAST','text/html':'<p>FIRST '+img('file:///QA-NO-READ/one.png','RED')+' BETWEEN '+img('cid:other','BLUE')+' LAST</p>','text/rtf':'{\\rtf1 FIRST '+rtfImage(pics[0])+' BETWEEN '+rtfImage(pics[1])+' LAST}'},[fileData(0,'application/octet-stream')])
      const d=supplement();await d.waitFor();await d.locator('.paste-picture-gallery img').nth(1).waitFor();assert.equal(await d.locator('.paste-picture-gallery img').count(),2)
      await d.getByRole('combobox',{name:'第 1 处使用的图片'}).selectOption('1');await d.getByRole('combobox',{name:'第 2 处使用的图片'}).selectOption('0')
      await click(d,'插入完整图文');pix=[1,0];words=['FIRST','BETWEEN','LAST'];break
    }
    case 'unmatched': case 'unmatched-cancel':{
      await synthetic({'text/plain':'FIRST LAST','text/html':html(data(0)),'text/rtf':'{\\rtf1 '+rtfImage(pics[0])+rtfImage(pics[1])+rtfImage(pics[2])+'}'},[fileData(1)])
      const d=extras();await d.waitFor();assert.match(await d.innerText(),/2 张图片/)
      if(id.endsWith('cancel')){await click(d,'取消');cancel=true;break}
      await click(d,'额外图片在后');pix=[0,1,2];words=['FIRST','LAST'];break
    }
    case 'image-only-text':{
      // Browser ClipboardItem uses native OS clipboard and a trusted paste.
      osNative=true;await p.evaluate(async({html,text})=>navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([html],{type:'text/html'}),'text/plain':new Blob([text],{type:'text/plain'})})]),{html:img('https://qa.invalid/missing.png','A'),text:'INDEPENDENT TEXT'})
      await pane.press('Control+v')
      const d=supplement();await d.waitFor();const chooser=p.waitForEvent('filechooser');await d.getByRole('button',{name:'选择图片文件'}).click();await (await chooser).setFiles(picPaths[0]);await click(d,'插入完整图文')
      await click(order(),'文字在前');pix=[0];words=['INDEPENDENT TEXT'];break
    }
    case 'empty-html':{
      await synthetic({'text/plain':'INDEPENDENT TEXT','text/html':'<p><br></p><span hidden>NOTVISIBLE</span>'},[fileData(0,'image/jpeg')]);await click(order(),'图片在前')
      pix=[0];words=['INDEPENDENT TEXT'];absent=['NOTVISIBLE'];break
    }
    case 'bad-file-text':{
      await synthetic({'text/plain':'ONLY TEXT'},[{bytes:[65,66,67],type:'image/png',name:'invalid.png'}]);await click(order(),'仅粘贴文字');words=['ONLY TEXT'];break
    }
    case 'markdown-only':{
      await synthetic({'text/markdown':'**MARKDOWN WORDS**'});words=['MARKDOWN WORDS'];break
    }
    case 'uri-only':{
      await synthetic({'text/uri-list':'# synthetic comments\r\nhttps://example.test/qa\r\nfile:///QA-NO-READ/unavailable.png\r\nhttps://name:pass@example.test/'});words=['https://example.test/qa'];absent=['QA-NO-READ','name:pass'];break
    }
    case 'table-html':{
      await synthetic({'text/html':'<table><tr><th>CELL H1</th><th>CELL H2</th></tr><tr><td>DATA1</td><td>DATA2</td></tr></table>'});words=['CELL H1','CELL H2','DATA1','DATA2'];break
    }
    case 'supplement-race':{
      await synthetic({'text/plain':'FIRST LAST','text/html':html('cid:unavailable')})
      const d=supplement();await d.waitFor();const input=d.locator('input[type=file]')
      await input.setInputFiles(picPaths[0]);await d.getByText(/已提供/).waitFor();await input.setInputFiles(picPaths[1]);await d.getByText(/photo-1.png/).waitFor();await click(d,'插入完整图文');pix=[1];words=['FIRST','LAST'];break
    }
    case 'preview-limit':{
      await synthetic({'text/plain':'FIRST LAST','text/html':html('cid:missing')},[{bytes:[...big],type:'image/png',name:'large-preview.png'},fileData(0)])
      const d=supplement();await d.waitFor();await d.getByText(/large-preview.png.*无预览/).waitFor()
      await d.locator('.paste-picture-gallery img').first().waitFor();assert.equal(await d.locator('.paste-picture-gallery img').count(),1)
      await d.getByRole('combobox',{name:'第 1 处使用的图片'}).selectOption('1');await click(d,'插入完整图文')
      await click(extras(),'仅保留已识别图文');pix=[0];words=['FIRST','LAST'];break
    }
    case 'supplement-switch':{
      await synthetic({'text/plain':'FIRST LAST','text/html':html('cid:missing')})
      const d=supplement();await d.waitFor();await d.locator('input[type=file]').setInputFiles(picPaths[0])
      // The host owns document navigation even if the iframe has an open
      // chooser. The pending promise must never revive the old selection.
      priorTrace=await p.frames().find(fr=>fr.url().includes('/editor.html')).evaluate(()=>window.pasteEvidence);const other=mode+'-partial-rtf'
      const quick=p.locator('aside.sidebar input[role=combobox]');await quick.click();await quick.fill(other+'.md')
      await p.getByRole('option').filter({has:p.getByText(other+'.md',{exact:true})}).first().click()
      await p.waitForFunction(n=>document.title===n,other);await ready();await d.waitFor({state:'hidden'})
      switched=true;cancel=true;break
    }
    case 'windows-html-bitmap':case 'windows-text-bitmap':{
      osNative=true;const withHtml=id==='windows-html-bitmap'
      await nativeWrite(withHtml?html('file:///QA-NO-READ/missing.png'):'',withHtml?'FIRST LAST':'INDEPENDENT TEXT','{\\rtf1 FIRST '+rtfImage(pics[0])+' LAST}')
      await pane.press('Control+v')
      const sandbox=p.frames().find(fr=>fr.url().includes('/editor.html'))
      await sandbox.waitForFunction(()=>!!window.pasteEvidence)
      const trace=await sandbox.evaluate(()=>window.pasteEvidence)
      console.log('NATIVE WINDOWS',id,mode,trace)
      assert.equal(trace.trusted,true)
      if(withHtml){
        if(trace.htmlImages>0&&!trace.files.length&&!trace.types.some(t=>t.includes('rtf'))){
          const d=supplement();await d.waitFor();await d.locator('input[type=file]').setInputFiles(picPaths[0]);await click(d,'插入完整图文')
        }else if(!trace.htmlImages){await click(order(),'文字在前')}
        words=['FIRST','LAST']
      }else{await click(order(),'文字在前');words=['INDEPENDENT TEXT']}
      pix=[0];break
    }
   }
   const sandbox=p.frames().find(fr=>fr.url().includes('/editor.html'));if(!switched)await sandbox.waitForFunction(()=>!!window.pasteEvidence)
   const trace=priorTrace??await sandbox.evaluate(()=>window.pasteEvidence);assert.equal(trace.trusted,osNative)
   if(cancel){await supplement().waitFor({state:'hidden'});if(!switched)assert.equal(await view(),initial);assert.equal(await contentOf(f),source);assert.deepEqual(posts,[])}
   else{
     await wait(view,s=>words.every(w=>s.includes(w)),'pasted words missing')
     await pane.focus();await p.keyboard.press('Control+z');await wait(view,s=>s===initial,'undo did not restore text')
     await p.keyboard.press('Control+y');await wait(view,s=>words.every(w=>s.includes(w)),'redo did not restore text')
     const put=p.waitForResponse(r=>r.ok()&&r.request().method()==='PUT'&&r.url().endsWith('/content'))
     await p.keyboard.press('Control+s');await (await put).finished()
     const md=await contentOf(f)
     assert.ok(md.indexOf('BEFORE')<md.indexOf(words[0])&&md.indexOf(words.at(-1))<md.indexOf('AFTER'),md)
     assert.doesNotMatch(md,/TARGET/);for(const w of words)assert.ok(md.includes(w),md);for(const w of absent)assert.ok(!md.includes(w),md)
     const refs=[...md.matchAll(/!\[[^\]]*\]\(([^)]+?)#localmd-scale=85\)/g)].map(m=>m[1]);assert.equal(refs.length,pix.length,md);assert.equal(posts.length,pix.length)
     if(id==='image-only-text')assert.ok(md.indexOf('INDEPENDENT TEXT')<md.indexOf('!['),md)
     if(id==='empty-html')assert.ok(md.indexOf('![')<md.indexOf('INDEPENDENT TEXT'),md)
     if(id==='table-html')assert.match(md,/\|\s*CELL H1\s*\|\s*CELL H2/)
     if(id==='markdown-only')assert.match(md,/\*\*MARKDOWN WORDS\*\*/)
     for(const [i,ref] of refs.entries()){
       const real=path.resolve(notes,ref);assert.ok(!path.relative(images,real).startsWith('..'))
       const image=await sharp(real).removeAlpha().raw().toBuffer({resolveWithObject:true})
       assert.deepEqual([image.info.width,image.info.height],shapes[pix[i]]);assert.equal(image.data.subarray(0,3).toString('hex'),colors[pix[i]])
     }
     await p.reload();await ready();if(mode!=='wys'){await p.getByRole('button',{name:modes.wys,exact:true}).click();await ready()}
     const rp=frame.locator('.vditor-wysiwyg>.vditor-reset:visible')
     await wait(()=>rp.textContent(),s=>words.every(w=>s.includes(w)),'reopen lost text')
     if(pix.length){await rp.locator('img[data-lmd-src]').nth(pix.length-1).waitFor();const dims=await rp.locator('img[data-lmd-src]').evaluateAll(els=>Promise.all(els.map(async im=>{await im.decode();return [im.naturalWidth,im.naturalHeight]})));assert.deepEqual(dims,pix.map(i=>shapes[i]))}
   }
   assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);console.log('PASS',file,trace.trusted?'trusted':'synthetic',trace.types,trace.files)
  }finally{await context.close()}
 }
}finally{await browser?.close();await app?.close();assert.equal(path.dirname(base),path.resolve(os.tmpdir()));assert.match(path.basename(base),/^localmd-clipboard-formats-/);await fs.rm(base,{recursive:true,force:true,maxRetries:3})}
