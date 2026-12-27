// Read-only resolver and its exact legacy predicates in REAL Chromium DOM.
// The fixture tests offer deliberate hidden/malformed DOM selections; only
// the separate app tests use native mouse/keyboard and real Markdown rendering.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const report={fixtureChecks:[],appChecks:[],errors:[],external:[],parity:[],writes:0}
let bundle=(await build({entryPoints:['editor/edit-context-rich.ts'],bundle:true,format:'iife',globalName:'QAContext',write:false})).outputFiles[0].text+'\nglobalThis.qaEditContext=QAContext;'
const names={wysiwyg:'所见即所得',ir:'即时渲染'}
const markdown=[
  '# HeadingToken','','ParagraphToken','','- ListAlpha','- ListBravo','  - NestedItem','',
  '- [x] TaskToken','','> QuoteToken','>','> - InQuoteAlpha','> - InQuoteBravo','',
  '- ParentToken','','  > ListQuoteToken','',
  '| table | data |','| --- | --- |','| CellToken | `InlineToken` |','',
  '```text','FenceToken','```','','AfterGuard',''
].join('\n')
const fixtureHtml=`
 <button class=vditor-toolbar id=toolbar>H</button><input id=field>
 <pre id=pane class=vditor-reset contenteditable=true>
 <p id=p>Paragraph</p><h2 id=heading>Heading</h2>
 <ul><li id=li>One</li><li id=li2>Two<ul><li id=nested>Child</li></ul></li>
 <li id=loose><p id=label>Primary</p><p id=child>Continuation</p><blockquote><p id=childquote>QuoteChild</p></blockquote></li>
 <li class=vditor-task><input type=checkbox checked><span id=task>Done</span></li>
 <li><div data-type=code-block><pre class=vditor-wysiwyg__pre><code id=code>Fence</code></pre><pre class=vditor-wysiwyg__preview><code id=paint>Preview</code></pre></div></li>
 <li><table><tbody><tr><td id=cell>Cell <code id=inline>Inline</code></td><td id=cell2>Next</td></tr></tbody></table></li>
 <li data-lmd-fold=open><code data-lmd-fold-token>lmd:toggle</code><span id=foldtitle>Fold title</span><ul data-lmd-fold-body><li id=foldchild>Fold child</li></ul></li>
 <li data-lmd-fold=closed><code data-lmd-fold-token>lmd:toggle</code><span>Closed title</span><ul data-lmd-fold-body><li id=closedchild>Closed child</li></ul></li>
 <li><code>lmd:toggle</code> <span id=pendingfold>Pending fold</span><ul><li>child</li></ul></li><li><span contenteditable=false id=protected>Frozen</span></li></ul>
 <blockquote><p id=quote>Quote</p><ul><li id=quotedlist>List in Quote</li></ul></blockquote>
 <p><code id=inlineplain>Code</code></p><p id=imageP><img id=image data-lmd-src="synthetic-image.png"></p>
 <p><span class=vditor-ir__node data-type=code><span class=vditor-ir__marker id=irMarker>&#96;</span><code id=irInline>IR literal</code></span></p>
 <div data-type=code-block><pre class=vditor-ir__marker--pre><code id=irFence>IR Fence</code></pre></div>
 <pre class=vditor-wysiwyg__pre><code id=badFence>Malformed fence</code></pre><pre><code id=rawPre>Raw PRE</code></pre><div data-type=math-block><code id=math>Raw math</code></div>
 </pre>`.replaceAll('\n','') // A PRE is the actual Vditor rich editing surface.
const extract=`ctx=>({kind:ctx.kind,ancestors:ctx.ancestors,startKind:ctx.startKind,endKind:ctx.endKind,
 capability:ctx.capability,owner:ctx.owner,confidence:ctx.confidence,protectedSelection:ctx.protectedSelection,
 direction:ctx.selection.direction,range:ctx.range,selectionKind:ctx.selection.kind,
 sameBlock:ctx.sameBlock,sameListItem:ctx.sameListItem,sameListParent:ctx.sameListParent,sameCode:ctx.sameCode,
 sameCell:ctx.sameCell,projection:ctx.start?.projection,depth:ctx.start?.listDepth,guards:ctx.guards})`
bundle+='\nglobalThis.qaSnapshot='+extract+';'
let browser,context,svc,tmp
try {
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-sync']})
 report.chrome=browser.version()
 const unit=await browser.newPage()
 unit.on('pageerror',e=>report.errors.push('fixture: '+e.message))
 try{
  // PRE's HTML parser automatically closes certain invalid nested tags; use
  // the same DOM insertion semantics as Vditor, not an HTML parser accident.
  await unit.setContent('<button class=vditor-toolbar id=toolbar>H</button><input id=field><pre id=pane class=vditor-reset contenteditable=true></pre>')
  await unit.evaluate(html=>{const start=html.indexOf('<pre id=pane'),lo=html.indexOf('>',start)+1,hi=html.lastIndexOf('</pre>');document.querySelector('#pane').innerHTML=html.slice(lo,hi)},fixtureHtml)
  await unit.evaluate(bundle)
  // Every visible context is built from its own endpoint ancestry. This test
  // deliberately places selection via DOM; it is not claimed as user input.
  const matrix=[
   ['p','paragraph',['paragraph']],['heading','heading',['heading']],['li','listMain',['listMain']],
   ['nested','listMain',['listChild','listMain']],['label','listMain',['listMain']],['child','listChild',['listChild']],
   ['childquote','quote',['listChild','quote']],['task','task',['task']],
   ['code','codeFence',['listChild','codeFence']],['cell','tableCell',['listChild','tableCell']],
   ['inline','inlineCode',['listChild','tableCell','inlineCode']],['foldtitle','foldTitle',['listMain','foldTitle']],
   ['foldchild','listMain',['listChild','foldChild','listMain']],['closedchild','listMain',['listChild','foldChild','listMain']],
   ['quote','quote',['quote']],['quotedlist','listMain',['quote','listMain']],
   ['inlineplain','inlineCode',['paragraph','inlineCode']],['irInline','inlineCode',['paragraph','inlineCode']],
   ['irFence','codeFence',['codeFence']],['irMarker','inlineCode',['paragraph','inlineCode']],
   ['badFence','unknown',['unknown']],['rawPre','unknown',['unknown']],['math','unknown',['unknown']],['pendingfold','listMain',['listMain']]
  ]
  for(const [id,kind,ancestors] of matrix){
   const result=await unit.evaluate(([id,code])=>{
     const pane=document.querySelector('#pane'),el=document.querySelector('#'+id)
     const n=el.firstChild,node=n.nodeType===3?n:el
     getSelection().collapse(node,0)
     return qaSnapshot(qaEditContext.resolveRichContext({mode:id.startsWith('ir')?'ir':'wysiwyg',pane,target:pane}))
   },[id,extract])
   report.fixtureChecks.push({id,expected:kind,result})
   // A PRE without a validated fence owner is unknown, never real codeFence.
   if(id==='badFence'){assert.notEqual(result.kind,'codeFence');assert(result.ancestors.includes('unknown'))}
   else{assert.equal(result.kind,kind,id);assert.deepEqual(result.ancestors,ancestors,id)}
   assert.equal(result.range,null,'rich cannot claim source offsets')
   if(id==='closedchild'){assert.equal(result.protectedSelection,'known');assert.equal(result.capability,'protected')}
   if(id==='pendingfold')assert.equal(result.confidence,'ambiguous')
   if(id==='irMarker'){assert.equal(result.confidence,'ambiguous');assert.equal(result.capability,'protected')}
  }
  const edge=await unit.evaluate(code=>{
   const snap=qaSnapshot,pane=document.querySelector('#pane'),s=getSelection(),text=id=>document.querySelector('#'+id).firstChild
   const capture=(extra={})=>snap(qaEditContext.resolveRichContext({mode:'wysiwyg',pane,target:pane,...extra}))
   const results={}
   s.setBaseAndExtent(text('li2'),2,text('li'),1);results.reverseSibling=capture()
   s.setBaseAndExtent(text('child'),1,text('label'),2);results.crossChild=capture()
   s.setBaseAndExtent(text('code'),2,text('li'),1);results.mixedFence=capture()
   s.collapse(text('protected'),0);results.nonEditable=capture()
   s.collapse(text('paint'),1);results.previewPoint=capture()
   results.previewTarget=capture({target:document.querySelector('#paint')})
   s.collapse(text('p'),1);results.nativeField=capture({target:document.querySelector('#field')})
   results.toolbar=capture({target:document.querySelector('#toolbar')})
   for(const key of ['readOnly','composing','blocked','loading','reading'])results[key]=capture({guards:{[key]:true}})
   s.removeAllRanges();results.noSelection=capture()
   const r=document.createRange();r.selectNode(document.querySelector('#image'));s.addRange(r);results.image=capture()
   const stale=document.createElement('pre');results.stale=capture({pane:stale})
   return results
  },extract)
  report.edges=edge
  assert.equal(edge.reverseSibling.direction,'backward');assert.equal(edge.reverseSibling.kind,'unknown')
  assert.equal(edge.reverseSibling.sameListParent,true);assert.equal(edge.reverseSibling.sameListItem,false)
  assert.equal(edge.reverseSibling.protectedSelection,'unknown')
  assert.equal(edge.crossChild.sameBlock,false);assert.equal(edge.crossChild.sameListItem,true)
  assert.equal(edge.mixedFence.protectedSelection,'known');assert.equal(edge.mixedFence.capability,'protected')
  assert.equal(edge.nonEditable.capability,'protected');assert.equal(edge.previewPoint.projection,'paintedPreview')
  assert.equal(edge.previewTarget.owner,'preview');assert.equal(edge.previewTarget.selectionKind,'unknown')
  assert.equal(edge.nativeField.capability,'nativeField');assert.equal(edge.nativeField.selectionKind,'unknown')
  assert.equal(edge.toolbar.owner,'toolbar');assert.equal(edge.toolbar.selectionKind,'unknown')
  for(const key of ['readOnly','composing','blocked','loading','reading'])assert.equal(edge[key].capability,key)
  assert.equal(edge.noSelection.capability,'unknown');assert.equal(edge.image.kind,'image');assert.equal(edge.stale.kind,'unknown')
  const parity=await unit.evaluate(()=>{
    const pane=document.querySelector('#pane')
    // Compare node identity, not a serialization; these are the exact former
    // expressions from list-keyboard.ts and list-literal-quote.ts.
    const previousItem=node=>{
      const el=node.nodeType===Node.ELEMENT_NODE?node:node.parentElement,li=el?.closest('li')
      if(!li||!li.isContentEditable)return null
      const owner=el?.closest('pre,table,blockquote,details,input,textarea,button,[contenteditable="false"]')
      return owner&&li.contains(owner)?null:li
    }
    const previousLabel=node=>{
      if(!(node instanceof Text)&&!(node instanceof Element))return
      const label=node instanceof Text?node.parentElement:node,li=label?.closest('li')
      if(!label||!li||!pane.contains(li)||(label!==li&&!(label.tagName==='P'&&label.parentElement===li&&!label.previousElementSibling)))return
      return label
    }
    const walker=document.createTreeWalker(pane,NodeFilter.SHOW_ALL)
    const cases=[pane];for(let n=walker.nextNode();n;n=walker.nextNode())cases.push(n)
    const errors=[]
    for(const node of cases){
      if(qaEditContext.richListItemAt(node)!==previousItem(node))errors.push(['item',node.nodeName])
      if(qaEditContext.richListPrimaryLabel(pane,node)!==previousLabel(node))errors.push(['label',node.nodeName])
      const el=node.nodeType===Node.ELEMENT_NODE?node:node.parentElement
      const endpoint=qaEditContext.readRichEndpoint(pane,node)
      if(!endpoint||endpoint.node!==node||endpoint.native.code!==el?.closest('code'))errors.push(['nativeCode',node.nodeName])
      if(!endpoint||endpoint.native.cell!==el?.closest('td,th'))errors.push(['nativeCell',node.nodeName])
      const oldInline=(node instanceof Element?node:node.parentElement)?.closest('p,h1,h2,h3,h4,h5,h6,td,th,pre')
      if(qaEditContext.richInlineBlockAt(node)!==oldInline)errors.push(['inlineBlock',node.nodeName])
    }
    return {nodes:cases.length,assertions:cases.length*5,errors}
  })
  report.parity.push(parity);assert.deepEqual(parity.errors,[])
  const reuse=await unit.evaluate(()=>{
    const pane=document.querySelector('#pane'),selection=getSelection()
    const resolve=(target=pane,mode='wysiwyg')=>qaEditContext.resolveRichContext({mode,pane,target})
    const evidence=(c,p=pane,mode='wysiwyg')=>qaEditContext.nativeRangeEvidence(c,p,mode,selection,selection.getRangeAt(0))
    const el=id=>document.querySelector('#'+id),text=id=>el(id).firstChild
    const results=[]
    const check=(id,condition)=>results.push({id,pass:!!condition})
    for(const [a,b,mode] of [['p','p','wysiwyg'],['inline','inline','wysiwyg'],['inline','cell2','wysiwyg'],['foldtitle','closedchild','wysiwyg'],['irInline','cell2','ir'],['rawPre','code','wysiwyg'],['protected','paint','wysiwyg']]){
      selection.setBaseAndExtent(text(a),1,text(b),2)
      for(let i=0;i<2;i++){
        const r=selection.getRangeAt(0),captured=resolve(pane,mode),raw=evidence(captured,pane,mode)
        const native=n=>(n instanceof Element?n:n.parentElement)
        check(a+'-'+b+'-'+i,raw&&raw.start.code===native(r.startContainer).closest('code')&&raw.start.cell===native(r.startContainer).closest('td,th')&&
          raw.end.code===native(r.endContainer).closest('code')&&raw.end.cell===native(r.endContainer).closest('td,th'))
        selection.setBaseAndExtent(selection.focusNode,selection.focusOffset,selection.anchorNode,selection.anchorOffset)
        check('reversed-'+a+'-'+b+'-'+i,!evidence(captured,pane,mode))
      }
    }
    selection.collapse(text('inline'),1);const previous=resolve()
    selection.collapse(text('inline'),2);check('new offset',!evidence(previous))
    selection.collapse(text('cell2'),1);check('new endpoint',!evidence(previous))
    check('different mode',!evidence(resolve(),pane,'ir'))
    check('different pane',!evidence(resolve(),el('p')))
    check('native field',!evidence(resolve(el('field'))))
    check('preview target',!evidence(resolve(el('paint'))))
    const r=document.createRange();r.selectNode(el('image'));selection.removeAllRanges();selection.addRange(r)
    check('projected image',!evidence(resolve()))
    return results
  })
  report.nativeEvidence=reuse;assert.ok(reuse.every(row=>row.pass),JSON.stringify(reuse.filter(row=>!row.pass)))
 }finally{await unit.close()}

 tmp=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-edit-context-rich-'))
 const notes=path.join(tmp,'notes');await fs.mkdir(notes)
 const original=Buffer.from('\ufeff'+markdown.replaceAll('\n','\r\n'))
 const file=path.join(notes,'context.md');await fs.writeFile(file,original)
 const digest=b=>createHash('sha256').update(b).digest('hex')
 const initial=await fs.stat(file,{bigint:true})
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 context=await browser.newContext({viewport:{width:1366,height:900}})
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await context.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true');else{window.qaKeys=[];addEventListener('keydown',e=>window.qaKeys.push([e.key,e.isTrusted]),true)}})
 const p=await context.newPage()
 try{
  p.on('pageerror',e=>report.errors.push('app: '+e.message))
  p.on('request',req=>{if(req.method()==='PUT'&&/\/(content|drafts\/[^/]+)$/.test(req.url()))report.writes++})
  await p.goto(svc.ticket());await p.waitForFunction(()=>document.title==='context',{},{timeout:15000})
  const iframe=()=>p.frames().find(fr=>fr.url().includes('/editor.html'))
  const f=p.frameLocator('iframe.lmd-editor')
  const cases=[['HeadingToken','heading'],['ParagraphToken','paragraph'],['ListAlpha','listMain'],['ListBravo','listMain'],
   ['NestedItem','listMain'],['TaskToken','task'],['QuoteToken','quote'],['InQuoteBravo','listMain'],
   ['ListQuoteToken','quote'],['CellToken','tableCell'],['InlineToken','inlineCode']]
  for(const mode of ['wysiwyg','ir']){
    if(mode==='ir')await p.getByRole('button',{name:names[mode],exact:true}).click()
    await f.locator('html[data-mode='+mode+']').waitFor();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    await iframe().evaluate(bundle)
    const scope=f.locator('.vditor-'+mode+' > .vditor-reset:visible')
    const place=async token=>{
     const xy=await scope.evaluate((e,t)=>{
      const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
      for(let n=w.nextNode();n;n=w.nextNode()){
       const pos=n.data.indexOf(t);if(pos<0)continue
       const r=document.createRange();r.setStart(n,pos+2);r.setEnd(n,pos+3)
       const b=r.getBoundingClientRect();if(!b.width||!b.height)continue
       // Scroll the actual token into view before obtaining its mouse point.
       n.parentElement.scrollIntoView({block:'center',inline:'nearest'})
       const now=r.getBoundingClientRect();return [now.x+.1,now.y+now.height/2]
      }throw Error('missing token '+t)
     },token)
     const box=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(box.x+xy[0],box.y+xy[1])
    }
    const snapshot=()=>iframe().evaluate(([mode,code])=>{
      const pane=document.querySelector('.vditor-'+mode+' > .vditor-reset')
      const state=qaEditContext.resolveRichContext({mode,pane,target:document.activeElement})
      const s=getSelection()
      return {...qaSnapshot(state),actual:s?.anchorNode?.textContent,active:document.activeElement?.className}
    },[mode,extract])
    for(const [token,expected] of cases){
     await place(token)
     const result=await snapshot();report.appChecks.push({mode,token,expected,result})
     assert.equal(result.kind,expected,mode+' '+token)
     assert.equal(result.owner,'editor',mode+' '+token)
     assert.equal(result.range,null)
     assert(result.actual?.includes(token),mode+' click did not reach token '+token)
    }
    await place('ParagraphToken');await p.keyboard.press('Shift+ArrowLeft')
    const reverse=await snapshot();report.appChecks.push({mode,token:'reverse native',result:reverse})
    assert.equal(reverse.direction,'backward')
    await p.keyboard.press('ArrowRight')
    await p.keyboard.press('ArrowLeft')
    await p.keyboard.press('ArrowRight')
    const keys=await iframe().evaluate(()=>window.qaKeys)
    assert(keys.some(([k,t])=>k==='ArrowLeft'&&t),'native arrow not observed')
  }
  await p.waitForTimeout(cfg.save.draftDelayMs+250)
  assert.deepEqual(await fs.readFile(file),original)
  assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,initial.mtimeNs)
  assert.equal(report.writes,0,'context/navigation alone must not write')
  report.originalSha256=digest(original)
 }finally{await p.close()}
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.pass=true
}finally{
 await context?.close().catch(()=>{});await browser?.close().catch(()=>{});await svc?.close().catch(()=>{})
 if(tmp && path.dirname(path.resolve(tmp))===path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('LocalMD-edit-context-rich-'))await fs.rm(tmp,{recursive:true,force:true})
 if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(report,null,2))
 console.log(JSON.stringify({pass:report.pass??false,chrome:report.chrome,fixture:report.fixtureChecks.length,app:report.appChecks.length,parity:report.parity,writes:report.writes,errors:report.errors,external:report.external}))
}
