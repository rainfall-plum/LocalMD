// Mode change/physical Ctrl+S and reload against an isolated local Chrome profile.
import assert from 'node:assert/strict'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const root=await mkdtemp(path.join(os.tmpdir(),'localmd-sky-source-'))
const notes=path.join(root,'notes'), rows=[]
const br='\\\n', names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const bytes=src=>Buffer.from('\ufeff'+src.replaceAll('\n','\r\n'))
const refs='# Title\n\n[Ref][qa]\n\n[qa]: https://example.com/path "QA title"\n'
const list='## Title\n\nHard A'+br+'Hard B\n\n1. First\n2. Tail\n'
const plain=list.replace('1. First\n2. Tail','Tail')
const direct='## Title\n\nHard A\n\n1. First\n2. Tail\n'
let app,browser
const specs=[]
for(const mode of ['wysiwyg','ir']){
 specs.push({mode,name:'ref-'+mode,base:refs,target:'h1',needle:'Title',patch:'Title-TEST',direct:mode==='ir'})
 specs.push({mode,name:'list-'+mode,base:list,target:'li',needle:'Tail',patch:'Tail-TEST',direct:mode==='ir'})
 specs.push({mode,name:'paragraph-'+mode,base:plain,target:'p',needle:'Tail',patch:'Tail-TEST'})
}
specs.push({mode:'wysiwyg',name:'typed',base:direct,target:'p',needle:'Hard A',patch:'Hard A'+br+'Hard B',typed:true,direct:true})
const multiRefs=refs.replace('"QA title"',String.fromCharCode(34)+'QA \\"title\\" 中文 😀 &amp;lt;b&amp;gt;'+String.fromCharCode(34)).trimEnd()+'\n[unused]: /unused "also keep"\n'
const multiline=refs.replace('QA title','multi\nline')
const ul=list.replace('1. First\n2. Tail','- First\n- Tail')
const nested='## Title\n\n- Parent\n  - Nested A'+br+'    Nested B\n  - Child\n\nTail\n'
const quote='## Title\n\n> Quote A'+br+'> Quote B\n\n- First\n- Tail\n'
const emphasis='## Title\n\n**Hard A'+br+'Hard B**\n\n- First\n- Tail\n'
const literal='## Title\n\nLiteral \\ slash and '+String.fromCharCode(96)+'x\\y'+String.fromCharCode(96)+'\n\n- First\n- Tail\n'
for(const mode of ['wysiwyg','ir']){
 for(const [key,base,target,needle] of [['ref-special',multiRefs,'h1','Title'],['ref-multiline',multiline,'h1','Title'],['ul',ul,'li','Tail'],['nested',nested,'p','Tail'],['quote',quote,'li','Tail'],['emphasis',emphasis,'li','Tail'],['literal',literal,'li','Tail']]){
  specs.push({mode,name:key+'-'+mode,base,target,needle,patch:needle+'-TEST',direct:mode==='ir'})
 }
}
try{
 await mkdir(notes);for(const s of specs)await writeFile(path.join(notes,s.name+'.md'),bytes(s.base))
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'sky',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
 cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg';cfg.save.mode='manual'
 const probe=net.createServer();await new Promise((r,j)=>probe.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=probe.address().port;await new Promise(r=>probe.close(r));assert.notEqual(cfg.server.port,17680)
 app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
 const context=await browser.newContext({viewport:{width:1300,height:850},serviceWorkers:'block'})
 await context.addInitScript(()=>{if(top===window)try{localStorage.setItem('localmd.ui.allowMarkdownConversion','true')}catch{}})
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==app.origin,r=>r.abort())
 const page=await context.newPage();page.setDefaultTimeout(6500);const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 await page.goto(app.ticket());await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const catalog=await page.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return r.json()})
 const f=page.frameLocator('iframe.lmd-editor'),sv=f.locator('textarea.vditor-sv:visible')
 async function mode(m){await page.getByRole('button',{name:names[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor();await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()}
 for(const s of specs){
  const doc=catalog.docs.find(x=>x.path===s.name+'.md');assert(doc)
  const url=app.origin+'/?doc='+doc.docId,disk=path.join(notes,doc.path)
  await page.goto(url);await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  await mode(s.mode)
  const pane=f.locator('.vditor-'+s.mode+' > .vditor-reset[contenteditable=true]:visible')
  const target=pane.locator(s.target).filter({hasText:s.needle}).last()
  await target.click();await page.keyboard.press('End')
  if(s.typed){await page.keyboard.press('Shift+Enter');await page.keyboard.type('Hard B')}
  else await page.keyboard.type('-TEST')
  const expected=s.base.replace(s.needle,s.patch)
  let switched
  if(!s.direct){await mode('sv');switched=await sv.inputValue();await sv.focus()}
  const pending=page.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/api/docs/'+doc.docId+'/content')
  await page.keyboard.press('Control+s');const receipt=await pending;assert.equal(receipt.status(),200);assert.equal(await receipt.finished(),null)
  const actual=await readFile(disk)
  await page.reload();await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await mode('sv')
  const reopened=await sv.inputValue()
  rows.push({name:s.name,ok:(switched===undefined||switched===expected)&&actual.equals(bytes(expected))&&reopened===expected,
   ...(actual.equals(bytes(expected))?{}:{actual:actual.toString('utf8'),expected})})
  console.log(JSON.stringify(rows.at(-1)))
 }
 assert.deepEqual(errors,[]);assert.deepEqual(rows.filter(r=>!r.ok),[]);console.log('PASS '+rows.length+' actual edits, saves and source reloads; Chrome '+browser.version())
}finally{
 try{await browser?.close()}finally{try{await app?.close()}finally{assert.equal(path.dirname(root),os.tmpdir());assert(path.basename(root).startsWith('localmd-sky-source-'));await rm(root,{recursive:true,force:true,maxRetries:4})}}
}
