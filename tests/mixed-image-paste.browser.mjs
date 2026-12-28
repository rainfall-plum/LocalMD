// Trusted Chrome copy/paste across tabs, real temporary archive and saved files.
// Usage after build: node tests/mixed-image-paste.browser.mjs [wys|ir|sv|failure|cancel|unavailable]
import assert from 'node:assert/strict'
import net from 'node:net';import {once} from 'node:events'
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os'
import {chromium} from 'playwright';import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js';import {createServer} from '../dist/server/server.js'
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-mixed-paste-')), notes=path.join(root,'notes'), images=path.join(root,'images')
let app,browser,context
const args=process.argv.slice(2), source='LEFT pick RIGHT\n', modes={wys:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const line=(buf)=>buf.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n')
try{
  await fs.mkdir(notes)
  const configs=Object.keys(modes).flatMap(mode=>['selection','paragraphs','file','type','literal','failure','unavailable'].map(shape=>({mode,shape}))).concat([{mode:'wys',shape:'cancel'}])
  for(const {mode,shape} of configs)await fs.writeFile(path.join(notes,mode+'-'+shape+'.md'),'\ufeff'+source.replace('\n','\r\n'))
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:images})
  cfg.logging.enabled=false;cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg';cfg.save.mode='manual'
  const sock=net.createServer().listen(0,'127.0.0.1');await once(sock,'listening');cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
  app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const png=await sharp({create:{width:3,height:4,channels:3,background:'#fd1234'}}).png().toBuffer()
  const png2=await sharp({create:{width:5,height:2,channels:3,background:'#1234aa'}}).png().toBuffer()
  const uri=b=>'data:image/png;base64,'+b.toString('base64')
  for(const {mode,shape} of configs){
    if(args.length&&!args.includes(mode)&&!args.includes(shape)&&!args.includes(mode+'-'+shape))continue
    context=await browser.newContext({permissions:['clipboard-read','clipboard-write']})
    const p=await context.newPage(), donor=await context.newPage(),errors=[],refs=[],receipts=[]
    // Each independent context should only open its own fixture: startup=latest
    // can acquire another pending fixture's lease, and context.close() may leave
    // a valid server lease until TTL without the normal tab-close handshake.
    await p.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.startup','"blank"')})
    p.setDefaultTimeout(6500)
    await p.route(url=>/^https?:/.test(url.href)&&url.origin!==app.origin,r=>{errors.push('external request');return r.abort()})
    p.on('pageerror',e=>errors.push(e.message))
    await p.addInitScript(()=>window.addEventListener('paste',e=>{window.mixedPasteTrace={trusted:e.isTrusted,files:e.clipboardData.files.length,html:e.clipboardData.types.includes('text/html'),target:e.target.outerHTML?.split('>')[0],anchor:getSelection()?.anchorNode?.parentElement?.outerHTML.split('>')[0]}} ,true))
    p.on('response',async r=>{const pathname=new URL(r.url()).pathname;if(r.ok()&&r.request().method()==='POST'&&pathname.endsWith('/images'))refs.push((await r.json()).path)
      if(r.ok()&&r.request().method()==='PUT'&&pathname.endsWith('/content'))receipts.push(1)})
    const name=mode+'-'+shape,file=path.join(notes,name+'.md')
    let stage='open'
    try{
      await p.goto(app.ticket());const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
      await p.getByRole('button',{name:/搜索/}).first().waitFor();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(name+'.md')
      await p.getByRole('option').filter({has:p.getByText(name+'.md',{exact:true})}).first().click()
      await p.waitForFunction(n=>document.title===n,name);await ready()
      if(mode!=='wys'){await p.getByRole('button',{name:modes[mode],exact:true}).click();await ready()}
      const frame=p.frameLocator('iframe.lmd-editor'),pane=frame.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+(mode==='wys'?'wysiwyg':'ir')+' > .vditor-reset:visible')
      stage='copy';const img=(data,alt)=>'<img alt="'+alt+'" src="'+data+'">'
      const a=img(uri(png),'first'),b=img(uri(png2),'second')
      const html=shape==='file'||shape==='unavailable'?'<p>ALPHA '+img('https://unavailable.invalid/p.png','first')+' OMEGA</p>':
        shape==='paragraphs'?'<p>ALPHA</p><p>'+a+'</p><p>MIDDLE</p><p>'+a+'</p><p>OMEGA</p>':
        shape==='literal'?'<p>A_HEAD'+a+'B_MID'+b+'C_TAIL OMEGA</p>':
        '<p>ALPHA '+a+' MIDDLE '+b+' OMEGA</p>'
      await donor.route('**/qa-source',r=>r.fulfill({contentType:'text/html',body:'<meta charset=utf-8><main>'+html+'</main>'}))
      await donor.route('https://unavailable.invalid/**',r=>r.abort())
      await donor.goto(app.origin+'/qa-source');await donor.bringToFront()
      if(shape==='file'||shape==='unavailable')await donor.evaluate(async({html,png,file})=>{
        const types={'text/html':new Blob([html],{type:'text/html'}),'text/plain':new Blob(['ALPHA OMEGA'],{type:'text/plain'})}
        if(file)types['image/png']=new Blob([new Uint8Array(png)],{type:'image/png'})
        await navigator.clipboard.write([new ClipboardItem(types)])
      },{html,png:[...png],file:shape==='file'})
      else{
        await donor.locator('main').evaluate(el=>{const r=new Range();r.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(r)})
        await donor.keyboard.press('Control+c')
      }
      await p.bringToFront()
      // iframe ready means rendering is complete, not that the async edit lease has been acquired.
      await frame.locator(mode==='sv'?'#editor:not(.locked) textarea.vditor-sv:not([readonly]):not([disabled]):visible':'#editor:not(.locked) .vditor-'+(mode==='wys'?'wysiwyg':'ir')+' > .vditor-reset[contenteditable=true]:visible').waitFor()
      assert.equal(await pane.isEditable(),true,'paste requires an editable target')
      if(mode==='sv')await pane.click();else await pane.getByText(source.trim(),{exact:true}).first().click();await pane.evaluate(el=>{
        el.focus()
        if(el instanceof HTMLTextAreaElement){const at=el.value.indexOf('pick');assertPosition(at);el.setSelectionRange(at,at+4)}
        else{const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n;while(n=walk.nextNode()){const at=n.data.indexOf('pick');if(at>=0){const r=new Range();r.setStart(n,at);r.setEnd(n,at+4);getSelection().removeAllRanges();getSelection().addRange(r);break}}}
        function assertPosition(n){if(n<0)throw Error('source target not loaded')}
      })
      const selected=await pane.evaluate(el=>el instanceof HTMLTextAreaElement?el.value.slice(el.selectionStart,el.selectionEnd):String(getSelection()))
      assert.equal(selected,'pick')
      if(shape==='paragraphs')await p.keyboard.press('Control+a')
      let requests=0,release,seen;const gate=new Promise(r=>release=r),got=new Promise(r=>seen=r)
      if(shape==='failure'||shape==='cancel')await p.route('**/images',async r=>{
        if(r.request().method()!=='POST')return r.continue()
        if(++requests===2){seen();await gate;if(shape==='failure')return r.fulfill({status:507,contentType:'application/json',body:'{"message":"QA image write failed"}'})}
        return r.continue()
      })
      const viewText=()=>pane.evaluate(el=>el instanceof HTMLTextAreaElement?el.value:el.textContent)
      const originalDOM=await viewText()
      stage='paste';await p.keyboard.press('Control+v')
      assert.equal(await p.frames().find(f=>f.url().includes('/editor.html')).evaluate(()=>window.mixedPasteTrace?.trusted),true)
      if(shape==='failure'||shape==='cancel') {
        await Promise.race([got,new Promise((_,j)=>{const t=setTimeout(()=>j(Error('second upload missing')),4500);t.unref()})])
        if(shape==='cancel')await p.keyboard.type('X')
        release()
      }
      const notice=frame.locator('.lmd-paste-notice[role=status]')
      if(['failure','unavailable'].includes(shape)){await notice.waitFor();assert.equal(await frame.getByRole('dialog').count(),0);assert.ok(await pane.evaluate(el=>el===document.activeElement||el.contains(document.activeElement)))}
      if(shape==='cancel'){
        await notice.waitFor({timeout:4500});assert.match(await notice.textContent(),/变化|未插入|重试|重新粘贴/)
        assert.equal((await viewText()).trim(),'LEFT X RIGHT');assert.equal(line(await fs.readFile(file)),source);assert.equal(await pane.locator('img').count(),0)
      }else{
        for(let i=0;i<140&&!/OMEGA/.test(await viewText());i++)await p.waitForTimeout(35)
        assert.match(await viewText(),/OMEGA/)
        if(shape!=='type'){
        stage='undo';await p.keyboard.press('Control+z')
        for(let i=0;i<60&&/OMEGA/.test(await viewText());i++)await p.waitForTimeout(25)
        assert.equal(await viewText(),originalDOM)
        stage='redo';await p.keyboard.press('Control+y')
        for(let i=0;i<60&&!/OMEGA/.test(await viewText());i++)await p.waitForTimeout(25)
        assert.match(await viewText(),/OMEGA/)
        }else await p.keyboard.type('!')
        stage='save';const saved=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok())
        await p.keyboard.press('Control+s');await saved
        const actual=line(await fs.readFile(file)),md=(i,alt)=>'!['+alt+']('+refs[i]+'#localmd-scale=85)'
        const expected=shape==='literal'?'LEFT A\\_HEAD'+md(0,'first')+'B\\_MID'+md(1,'second')+'C\\_TAIL OMEGA RIGHT\n':shape==='file'?'LEFT ALPHA '+md(0,'first')+' OMEGA RIGHT\n':shape==='selection'||shape==='type'?'LEFT ALPHA '+md(0,'first')+' MIDDLE '+md(1,'second')+' OMEGA'+(shape==='type'?'!':'')+' RIGHT\n':
          'ALPHA\n\n'+md(0,'first')+'\n\nMIDDLE\n\n'+md(0,'first')+'\n\nOMEGA'+(mode==='sv'?'':'\n')
        const n=shape==='unavailable'?0:['selection','type','literal'].includes(shape)?2:1
        assert.equal(refs.length,n)
        if(shape==='failure'){
          assert.equal(requests,2);assert.match(actual,/^LEFT ALPHA /);assert.ok(actual.includes(md(0,'first')));assert.match(actual,/ MIDDLE [^\n]* OMEGA RIGHT\n$/);assert.doesNotMatch(actual,/!\[second\]/)
        }else if(shape==='unavailable'){assert.equal(actual,'LEFT ALPHA [first](https://unavailable.invalid/p.png) OMEGA RIGHT\n')}
        else assert.equal(actual,expected)
        if(n){const imgPath=path.resolve(notes,refs[0]);assert.ok(!path.relative(images,imgPath).startsWith('..'))
          const m=await sharp(await fs.readFile(imgPath)).metadata();assert.equal(m.width,3);assert.equal(m.height,4)}
        if(mode!=='sv')assert.equal(await pane.locator('img[data-lmd-src]').count(),shape==='paragraphs'?2:n)
        assert.equal(receipts.length,1)
        if(shape==='literal'){
          await p.reload();await ready()
          if(mode!=='wys'){await p.getByRole('button',{name:modes.wys,exact:true}).click();await ready()}
          const rich=frame.locator('.vditor-wysiwyg > .vditor-reset:visible'),pictures=rich.locator('img[data-lmd-src]')
          await pictures.nth(1).waitFor()
          const structure=await rich.evaluate(el=>{const scan=document.createTreeWalker(el,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);const result=[];let n;while(n=scan.nextNode()){if(n.nodeName==='IMG')result.push('IMG');else if(n.nodeType===3&&!n.parentElement.closest('[data-type=backslash] > span'))result.push(n.data)}return result.join('')})
          assert.match(structure,/A_HEADIMG.*B_MIDIMG.*C_TAIL/,'literal underscores must remain visible after save and reopen')
          for(let i=0;i<2;i++)assert.equal(await pictures.nth(i).evaluate(async el=>{await el.decode();return el.naturalWidth}),i===0?3:5)
          await p.getByRole('button',{name:modes.sv,exact:true}).click();await ready()
          const preview=frame.locator('.vditor-preview > .vditor-reset:visible')
          await preview.locator('img').nth(1).waitFor()
          const rendered=await preview.evaluate(el=>[...el.childNodes].map(n=>n.textContent).join(''))
          assert.match(rendered,/A_HEADB_MIDC_TAIL/,'rendered Markdown must preserve underscores without visible escapes')
        }
      }
      if(shape!=='literal')assert.equal(await p.frames().find(f=>f.url().includes('/editor.html')).evaluate(()=>window.mixedPasteTrace?.trusted),true)
      assert.deepEqual(errors,[]);console.log('PASS',name)
    }catch(e){console.error('FAIL',name,stage,e.message,'uploads',refs,'notices',await p.locator('[role=alert],.toast').allTextContents());console.error(await p.frames().find(f=>f.url().includes('/editor.html'))?.evaluate(()=>({trace:window.mixedPasteTrace,pane:document.querySelector('.vditor-wysiwyg>.vditor-reset')?.innerHTML.slice(0,1000),text:document.querySelector('textarea.vditor-sv')?.value})));process.exitCode=1}
    finally{await context.close();context=undefined}
  }
}finally{await context?.close();await browser?.close();await app?.close();assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^localmd-mixed-paste-/);await fs.rm(root,{recursive:true,force:true,maxRetries:3})}
