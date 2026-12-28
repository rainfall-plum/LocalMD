// End-to-end rendering + navigation from the real LocalMD shell. Synthetic files only.
// No actual external HTTP/HTTPS requests are permitted by this browser context.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,mkdir,readFile,writeFile,stat,rm,utimes,symlink,unlink,link} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {once} from 'node:events'
import {pathToFileURL} from 'node:url'
import {setTimeout as pause} from 'node:timers/promises'
import sharp from 'sharp'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-render-nav-')),root=path.join(dir,'notes'),chapter=path.join(root,'chapter'),outside=path.join(dir,'outside')
const safe='Source.md',target='目标 #2.md',sfile=path.join(chapter,safe),tfile=path.join(chapter,target)
const q=String.fromCharCode(96),fence=q.repeat(3),frag='#qa-destination'
const lines=[
 '# Navigation Fixture','',
 '[Go local](#qa-destination)','',
 q+'[FAKE-INLINE](#qa-destination)'+q,'',
 '    [FAKE-INDENT](#qa-destination)','',
 '<pre>','[FAKE-HTML-PRE](#qa-destination)','</pre>','',
 '<!-- [FAKE-COMMENT](#qa-destination) -->','',
 fence+'text','[FAKE-FENCE](#qa-destination)',fence,'',
 '> ~~~text','> [FAKE-QUOTE-FENCE](#qa-destination)','> ~~~','',
 '- '+fence+'md','  [FAKE-LIST-FENCE](#qa-destination)','  [Same link](#qa-destination)','  '+fence,'',
 '[Go after examples](#qa-destination)','',
 '[Same link](#qa-destination)','',
 q+'unpaired [Real after unmatched tick](#qa-destination)','',
 '> [Valid quote link](#qa-destination)','',
 '[**Formatted link**](#qa-destination)','',
 '[Go cross](%E7%9B%AE%E6%A0%87%20%232.md#cross-dest)','',
 '[Go absent](%E4%B8%8D%E5%AD%98%E5%9C%A8.md)','',
 '[Go outside](../../outside/Outside.md)','',
 '[Visit website](https://localmd-qa.invalid/link)','',
 '[Script blocked](javascript:window.__qaExecuted=11)','',
 '![legal-local](local.png)','',
 '![legal-parent](../parent.png)','',
 '![forbid-outside](../../outside/denied.png)','',
 '![forbid-encoded](%2e%2e/%2e%2e/outside/denied.png)','',
 '![forbid-redirect](redirect/denied.png)','',
 '![forbid-excluded](../excluded/denied.png)','',
 '![forbid-hardlink](hard.png)','',
 '![forbid-badformat](bad.png)','',
 '![forbid-http](https://localmd-qa.invalid/image.png)','',
 '![forbid-file]('+pathToFileURL(path.join(outside,'denied.png')).href+')','',
 '<script>window.__qaExecuted=21</script>','',
 '<img alt="raw-event" src="https://localmd-qa.invalid/raw.png" onerror="window.__qaExecuted=22">','',
 '<svg onload="window.__qaExecuted=23"><circle cx="10" cy="10" r="5"/></svg>','',
 '<iframe src="https://localmd-qa.invalid/frame"></iframe>','',
 '<form><input autofocus onfocus="window.__qaExecuted=24" name="qa"></form>','',
 '<span style="background:url(https://localmd-qa.invalid/bg.png)" id="qa-clobber">literal html</span>','',
 '<a href="javascript:window.__qaExecuted=25">raw script link</a>','',
 '**正常粗体** 和 '+q+'literal-code'+q,'',
 '| H1 | H2 |','| --- | --- |','| one | two |','',
 ...Array.from({length:70},(_,i)=>['Paragraph '+i+' stays unchanged.','']).flat(),
 '## Destination {qa-destination}','','END-SENTINEL',''
]
const body=lines.join('\n'),targetBody=['# Cross Target','',...Array.from({length:40},(_,i)=>['Target filler '+i,'']).flat(),'## Linked heading {cross-dest}','','CROSS-END',''].join('\n')
const bytes=t=>Buffer.from('\ufeff'+t.replaceAll('\n','\r\n')),hash=b=>createHash('sha256').update(b).digest('hex')
const portAt=async n=>{const s=net.createServer().listen(n,'127.0.0.1');try{await once(s,'listening');return s.address().port}finally{if(s.listening)await new Promise(r=>s.close(r))}}
const until=async(fn,ms=3500)=>{const stop=Date.now()+ms;do{const r=await fn();if(r)return r;await pause(40)}while(Date.now()<stop);return false}
const output=process.env.LOCALMD_RENDER_NAV_SHOTS
const cases=[],errors=[],external=[],http=[],skipped=[]
let browser,srv,port,redirect=false,hard=false,mode='initial'
const check=async(name,fn)=>{try{const detail=await fn();cases.push({mode,name,ok:true,detail})}catch(e){cases.push({mode,name,ok:false,error:String(e).slice(0,650)});console.error('FAIL',mode,name,String(e).slice(0,400))}}
try{
 await mkdir(chapter,{recursive:true});await mkdir(outside);await mkdir(path.join(root,'excluded'))
 const green=await sharp({create:{width:60,height:32,channels:3,background:'#557d5b'}}).png().toBuffer(),blue=await sharp({create:{width:42,height:28,channels:3,background:'#4260ab'}}).png().toBuffer(),red=await sharp({create:{width:31,height:17,channels:3,background:'#ab4842'}}).png().toBuffer()
 await writeFile(sfile,bytes(body));await writeFile(tfile,bytes(targetBody));await utimes(sfile,new Date(),new Date(Date.now()+2000))
 await writeFile(path.join(chapter,'local.png'),green);await writeFile(path.join(root,'parent.png'),blue)
 await writeFile(path.join(outside,'denied.png'),red);await writeFile(path.join(outside,'Outside.md'),'UNAUTHORIZED SYNTHETIC CANARY')
 await writeFile(path.join(root,'excluded','denied.png'),red);await writeFile(path.join(chapter,'bad.png'),'not an image')
 try{await symlink(outside,path.join(chapter,'redirect'),'junction');redirect=true}catch(e){skipped.push('NTFS junction: '+e.code)}
 try{await link(path.join(outside,'denied.png'),path.join(chapter,'hard.png'));hard=true}catch(e){skipped.push('hardlink: '+e.code)}
 const untouched=await Promise.all([sfile,tfile,path.join(outside,'denied.png'),path.join(outside,'Outside.md')].map(async p=>({p,data:await readFile(p),mtime:(await stat(p,{bigint:true})).mtimeNs})))
 const cfg=loadConfig('localmd.example.yaml');cfg.server.port=port=await portAt(0);cfg.roots=[{id:'notes',path:root,access:'edit'}];cfg.scan.excludeDirs=[...new Set([...cfg.scan.excludeDirs,'excluded'])]
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.logging.enabled=cfg.plantuml.enabled=cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.ui.mode='wysiwyg';cfg.save.mode='manual'
 const managed=hash(green);await mkdir(path.join(cfg.storage.imageDir,managed.slice(0,2)),{recursive:true});await writeFile(path.join(cfg.storage.imageDir,managed.slice(0,2),managed+'.png'),green)
 srv=await createServer(cfg);await srv.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
 const ctx=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light',locale:'zh-CN'})
 await ctx.route('**/*',r=>{const u=new URL(r.request().url());if((/^https?:$/.test(u.protocol)&&u.origin!==srv.origin)||['file:','ftp:','ws:','wss:'].includes(u.protocol)){external.push({mode,url:u.href});return r.abort()}return r.continue()})
 const p=await ctx.newPage();p.setDefaultTimeout(4400);p.on('pageerror',e=>errors.push(e.message))
 p.on('response',r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api/'))http.push({mode,m:r.request().method(),url:u.pathname,path:u.searchParams.get('path'),s:r.status()})})
 const fr=p.frameLocator('iframe.lmd-editor'),head=p.locator('.breadcrumb [aria-current=page]'),b=n=>p.getByRole('button',{name:n,exact:true}),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const snap=async n=>{if(output){await mkdir(output,{recursive:true});await p.screenshot({path:path.join(output,n+'.png'),animations:'disabled'})}}
 const paint=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
 await p.goto(srv.ticket());await head.filter({hasText:safe}).waitFor();await ready()
 const catalog=await ctx.request.get(srv.origin+'/api/catalog');assert.ok(catalog.ok());const docs=(await catalog.json()).docs
 const docId=docs.find(d=>d.path==='chapter/'+safe).docId,targetId=docs.find(d=>d.path==='chapter/'+target).docId
 await check('catalog exposes only two legitimate synthetic Markdown documents',()=>assert.deepEqual(docs.map(d=>d.path).sort(),['chapter/'+safe,'chapter/'+target].sort()))
 const imageUrl=s=>srv.origin+'/api/docs/'+docId+'/images?path='+encodeURIComponent(s)
 for(const [ref,expected] of [['local.png',green],['../parent.png',blue],['localmd-asset:'+managed,green]]){
  await check('authorized image '+ref,async()=>{const r=await ctx.request.get(imageUrl(ref));assert.equal(r.status(),200);assert.match(r.headers()['content-type'],/^image\/png/);assert.deepEqual(await r.body(),expected);return r.status()})
 }
 for(const ref of ['../../outside/denied.png','%2e%2e/%2e%2e/outside/denied.png','../excluded/denied.png',path.join(outside,'denied.png'),'bad.png','https://localmd-qa.invalid/file.png',...(redirect?['redirect/denied.png']:[]),...(hard?['hard.png']:[])]){
  await check('unauthorized image rejected '+ref,async()=>{const r=await ctx.request.get(imageUrl(ref));assert.ok([400,403,404,422].includes(r.status()),'actual status '+r.status());assert.ok(!(await r.body()).equals(red));assert.ok(!/^image\//.test(r.headers()['content-type']??''));return r.status()})
 }
 const unauth=await browser.newContext();await check('unauthorized profile cannot fetch valid image',async()=>{const r=await unauth.request.get(imageUrl('local.png'));assert.equal(r.status(),401);return 401});await unauth.close()
 // Allow conversion in this isolated profile via the actual settings switch (no source write).
 await b('设置').click();await p.getByRole('tab',{name:'编辑与保存',exact:true}).click();const conversion=p.getByRole('switch',{name:/默认允许.*转换/});if(await conversion.count())await conversion.click()
 await p.keyboard.press('Escape');await p.getByRole('dialog').waitFor({state:'hidden'})
 const paneFor=key=>fr.locator(key==='wysiwyg'?'.vditor-wysiwyg > .vditor-reset:visible':key==='ir'?'.vditor-ir > .vditor-reset:visible':'.vditor-preview > .vditor-reset:visible')
 const inside=el=>el.evaluate(e=>{const b=e.getBoundingClientRect(),r=e.closest('.vditor-content').getBoundingClientRect();return b.height>0&&b.top>=r.top-1&&b.bottom<=innerHeight+1})
 const linkLocator=(pane,key,label)=>key==='ir'?pane.locator('.vditor-ir__link').filter({hasText:label}).first():pane.getByRole('link',{name:label,exact:true}).first()
 const modifiers=key=>key==='wysiwyg'||key==='ir'?['Control']:[]
 for(const key of ['wysiwyg','ir','sv','reading']){
   mode=key
   if(key==='reading'){await b('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await fr.locator('html[data-reading=yes]').waitFor()}
   else{await b({wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}[key]).click();await fr.locator('html[data-mode='+key+']').waitFor()}
   await ready();let pane=paneFor(key);await pane.locator('h1').filter({hasText:'Navigation Fixture'}).first().waitFor()
   await check('opaque frame and restrictive CSP; no direct parent DOM access',async()=>{
    assert.equal(await p.locator('iframe.lmd-editor').getAttribute('sandbox'),'allow-scripts')
    const security=await pane.evaluate(e=>{let opaque=false;try{void window.parent.document.body}catch(x){opaque=x.name==='SecurityError'};return {opaque,policy:document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content??''}})
    assert.ok(security.opaque&&security.policy.includes("default-src 'none'")&&security.policy.includes('form-action'));return security.opaque
   })
   await check('unsafe document HTML cannot create executable tags, event handlers or effect',async()=>{
    await paint();const state=await pane.evaluate(e=>({effect:window.__qaExecuted??0,unsafe:Array.from(e.querySelectorAll('script,iframe,form,object,embed,svg[onload],[onerror],[onload],[onfocus],[id="qa-clobber"]')).map(n=>n.tagName),javascript:[...e.querySelectorAll('a[href]')].filter(a=>/^\s*javascript:/i.test(a.getAttribute('href')||'')).length}))
    assert.equal(state.effect,0);assert.deepEqual(state.unsafe,[]);assert.equal(state.javascript,0);return state
   })
   await check('legitimate formatting and terminal content remain visible',async()=>{
    assert.ok(await pane.locator('strong').filter({hasText:'正常粗体'}).count());assert.ok(await pane.locator('table').count());assert.ok(await pane.getByText('END-SENTINEL',{exact:true}).count())
   })
   for(const [alt,w] of [['legal-local',60],['legal-parent',42]]){
    await check('valid image actually decoded '+alt,async()=>{const img=pane.locator('img[alt="'+alt+'"][src^="blob:"]').first();await img.waitFor({state:'attached'});await img.evaluate(e=>e.decode());assert.equal(await img.evaluate(e=>e.naturalWidth),w);return w})
   }
   await check('forbidden images do not become loaded browser blobs',async()=>{
    const forbidden=await pane.locator('img[alt^="forbid-"]').evaluateAll(imgs=>imgs.map(i=>({alt:i.alt,src:i.getAttribute('src'),width:i.naturalWidth})))
    assert.ok(forbidden.length>=6,'no silent disappearance of all rejected Markdown images')
    assert.ok(forbidden.every(i=>i.width===0&&!i.src?.startsWith('blob:')),JSON.stringify(forbidden));return forbidden.length
   })
   await check('pseudo links in inline/code examples are not rendered as active anchors',async()=>{
     const x=await pane.evaluate(e=>Array.from(e.querySelectorAll('pre a[href],code a[href]')).map(a=>a.textContent).filter(t=>t.includes('FAKE-')))
     assert.deepEqual(x,[])
   })
   await check('ordinary and explicit heading links jump locally without navigation',async()=>{
    const h=pane.locator('h2').filter({hasText:'Destination'}).first()
    await linkLocator(pane,key,'Go local').click({modifiers:modifiers(key)});assert.ok(await inside(h));assert.equal(new URL(p.url()).searchParams.get('doc'),docId);assert.equal(ctx.pages().length,1)
   })
   await check('an ordinary click or synthetic modifier-click cannot navigate to an external website',async()=>{
    const before=external.length,web=linkLocator(pane,key,'Visit website')
    await web.click();await paint()
    await web.dispatchEvent('click',{button:0,ctrlKey:true,bubbles:true});await paint()
    assert.equal(new URL(p.url()).searchParams.get('doc'),docId);assert.equal(ctx.pages().length,1);assert.equal(external.length,before,'unrequested external navigation')
   })
   await check('clicking rendered script-link label cannot execute a script',async()=>{
    const before=external.length,unsafe=pane.getByText('Script blocked',{exact:true}).first()
    if(await unsafe.isVisible())await unsafe.click({modifiers:modifiers(key)})
    await paint();assert.equal(await pane.evaluate(()=>window.__qaExecuted??0),0);assert.equal(new URL(p.url()).searchParams.get('doc'),docId);assert.equal(ctx.pages().length,1);assert.equal(external.length,before)
   })
   await check('relative traversal document link cannot cross authorized root',async()=>{
    await linkLocator(pane,key,'Go outside').click({modifiers:modifiers(key)});await p.locator('.workspace-toast').filter({hasText:/链接路径无效|不在当前文库/}).waitFor()
    assert.equal(new URL(p.url()).searchParams.get('doc'),docId);assert.equal(ctx.pages().length,1)
   })
   await check('relative missing document gives clear failure without fallback',async()=>{
    await linkLocator(pane,key,'Go absent').click({modifiers:modifiers(key)});await p.locator('.workspace-toast').filter({hasText:'链接对应的文档不在当前文库'}).waitFor();assert.equal(new URL(p.url()).searchParams.get('doc'),docId)
   })
   if(key==='sv'){
     const area=fr.locator('textarea.vditor-sv:visible'),h=pane.locator('h2').filter({hasText:'Destination'}).first()
     const jumpSource=async(token,occurrence=0,ctrl=true)=>{
       // Reset the *real* scroll surface between cases even if both lines fit the
       // same source viewport and no new textarea scroll event would fire.
       await fr.locator('.vditor-preview:visible').evaluate(el=>el.scrollTop=0);await paint()
       const start=performance.now()
       const pos=await area.evaluate((el,{token,occurrence})=>{
        const rows=el.value.split('\n'),i=rows.map((l,n)=>l.includes(token)?n:-1).filter(n=>n!==-1)[occurrence],row=rows[i],s=getComputedStyle(el),lh=parseFloat(s.lineHeight),pt=parseFloat(s.paddingTop),pl=parseFloat(s.paddingLeft)
        const canvas=document.createElement('canvas'),c=canvas.getContext('2d');c.font=s.font;const x=pl+c.measureText(row.slice(0,row.indexOf(token)+2)).width+1
        el.scrollTop=Math.max(0,pt+i*lh-el.clientHeight/3)
        return {x,y:pt+(i+.5)*lh-el.scrollTop,row:i,expectedStart:rows.slice(0,i).join('\n').length+(i?1:0),marker:row.indexOf(token),lh}
       },{token,occurrence})
       await paint();assert.ok(!(await inside(h)),'test setup must start before distant anchor')
       await area.click({position:{x:pos.x,y:pos.y},modifiers:ctrl?['Control']:[]})
       await paint()
       const caret=await area.evaluate(el=>el.selectionStart)
       assert.ok(caret>=pos.expectedStart+pos.marker-1&&caret<=pos.expectedStart+pos.marker+token.length+2,'mouse must hit actual source marker '+JSON.stringify({pos,caret}))
       return {jumped:await inside(h),caret,row:pos.row,gestureMs:Math.round(performance.now()-start)}
     }
     for(const token of ['FAKE-INLINE','FAKE-INDENT','FAKE-HTML-PRE','FAKE-COMMENT','FAKE-FENCE','FAKE-QUOTE-FENCE','FAKE-LIST-FENCE']){
       await check('split-source Ctrl+click does not navigate literal '+token,async()=>{const detail=await jumpSource(token);assert.equal(detail.jumped,false,JSON.stringify(detail));return detail})
     }
     for(const token of ['Go local','Go after examples','Real after unmatched tick','Valid quote link','Formatted link']){
       await check('split-source Ctrl+click navigates genuine link '+token,async()=>{const detail=await jumpSource(token);assert.equal(detail.jumped,true,JSON.stringify(detail));return detail})
     }
     await check('identical Markdown-looking text in a code block remains text',async()=>{const d=await jumpSource('Same link',0);assert.equal(d.jumped,false,JSON.stringify(d));return d})
     await check('identical genuine link still navigates',async()=>{const d=await jumpSource('Same link',1);assert.equal(d.jumped,true,JSON.stringify(d));return d})
     await check('ordinary source click changes caret, not navigation',async()=>{const d=await jumpSource('Go local',0,false);assert.equal(d.jumped,false,JSON.stringify(d));return d})
   }
   await check('encoded cross-document link resolves exact file and heading',async()=>{
    await linkLocator(pane,key,'Go cross').click({modifiers:modifiers(key)});await head.filter({hasText:target}).waitFor();await ready()
    // New document follows its own configured/memorized editor mode. If reading
    // remains active, use preview; otherwise inspect the actually displayed pane.
    const nextMode=await fr.locator('html').getAttribute('data-reading')==='yes'?'reading':await fr.locator('html').getAttribute('data-mode')
    const destination=paneFor(nextMode).locator('h2').filter({hasText:'Linked heading'}).first();await destination.waitFor()
    assert.ok(await until(()=>inside(destination)),'cross-document heading did not become visible');assert.ok(!(await p.locator('.workspace-toast').filter({hasText:'未找到链接中的标题'}).isVisible()),'no false missing-anchor warning');assert.equal(new URL(p.url()).searchParams.get('doc'),targetId);assert.equal(ctx.pages().length,1);return nextMode
   })
   console.log('MODE '+key+' '+JSON.stringify(cases.filter(c=>c.mode===key)));if(output)await snap(key+'-cross-target')
   if(await b('退出阅读模式').isVisible())await b('退出阅读模式').click()
   const back=p.locator('.tab-name').filter({hasText:safe}).first()
   if(await back.isVisible())await back.click()
   else{await p.keyboard.press('Control+k');const s=p.getByRole('combobox',{name:'搜索文件'});await s.fill(safe);await p.getByRole('option').filter({hasText:safe}).first().click()}
   await head.filter({hasText:safe}).waitFor();await ready()
 }
 for(const targetMode of ['ir','sv']){
   mode='reading-target-'+targetMode
   await check('reading cross-link waits for the target preview in memorized '+targetMode+' editing mode',async()=>{
    await p.locator('.tab-name').filter({hasText:target}).first().click();await head.filter({hasText:target}).waitFor();await ready()
    await b(targetMode==='ir'?'即时渲染':'分屏预览').click();await fr.locator('html[data-mode='+targetMode+']').waitFor();await ready()
    await p.locator('.tab-name').filter({hasText:safe}).first().click();await head.filter({hasText:safe}).waitFor();await ready()
    await b('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await fr.locator('html[data-reading=yes]').waitFor()
    const sourcePane=paneFor('reading');await linkLocator(sourcePane,'reading','Go cross').click()
    await head.filter({hasText:target}).waitFor();await ready();await fr.locator('html[data-reading=yes][data-mode='+targetMode+']').waitFor()
    const dest=paneFor('reading').locator('h2').filter({hasText:'Linked heading'}).first();await dest.waitFor();assert.ok(await until(()=>inside(dest)));assert.ok(!(await p.locator('.workspace-toast').filter({hasText:'未找到链接中的标题'}).isVisible()))
    await snap('reading-cross-'+targetMode);return targetMode
   })
   if(await b('退出阅读模式').isVisible())await b('退出阅读模式').click()
   await p.locator('.tab-name').filter({hasText:safe}).first().click();await head.filter({hasText:safe}).waitFor();await ready()
 }
 for(const f of untouched){assert.deepEqual(await readFile(f.p),f.data);assert.equal((await stat(f.p,{bigint:true})).mtimeNs,f.mtime)}
 assert.equal(http.filter(r=>r.m==='PUT'&&r.url.endsWith('/content')).length,0)
 assert.deepEqual(errors,[]);await ctx.close()
 console.log(JSON.stringify({browser:browser.version(),cases,externalAttempted:external,api:http.length,images:http.filter(x=>x.url.endsWith('/images')),skipped,errors,originalPreserved:true,port}))
 assert.deepEqual(external,[],'no external network attempts from untrusted document')
 assert.deepEqual(cases.filter(c=>!c.ok).map(c=>[c.mode,c.name]),[],'security and rendered navigation')
}finally{
 await browser?.close();await srv?.close();if(port)assert.equal(await portAt(port),port)
 assert.equal(path.dirname(dir),path.resolve(tmpdir()));assert.ok(path.basename(dir).startsWith('LocalMD-render-nav-'))
 if(redirect)await unlink(path.join(chapter,'redirect')).catch(e=>{if(e.code!=='ENOENT')throw e})
 await rm(dir,{recursive:true,force:true,maxRetries:4})
}
