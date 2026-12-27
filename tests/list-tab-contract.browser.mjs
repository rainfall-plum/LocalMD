// Real Chrome Tab contract against synthetic files. Deliberate failure is not a passing oracle.
// Source editor keeps literal Enter: to make a source list item, type its Markdown marker after Enter.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import os from 'node:os'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const prefix='BeforeGuard\n\n', suffix='\n\nAfterGuard\n'
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const decode=b=>b.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n')
const canonical=s=>s.replace(/^( *[-*+] \[)X(\] )/gm,'$1x$2').replace(/^( *)(?:\*|\+) /gm,'$1- ')
const modes=(process.env.MODES||'wysiwyg,ir,sv').split(',')
const filter=(process.env.CASES||'').split(',').filter(Boolean)
const kinds=(process.env.KINDS||'ul,ol,task').split(',')
const names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const choices=[]
// S4 fixed both formerly excluded empty-task cases. All 144 are required.
assert(process.argv.length===2,'unknown Tab contract CLI argument')
const excludedKnownS4=[]
const marker=(k,n,checked=false)=>k==='ol'?n+'. ':k==='task'?(checked?'- [x] ':'- [ ] '):'- '
const width=k=>k==='ol'?3:2
const row=(k,depth,num,label,checked=false)=>' '.repeat(depth*width(k))+marker(k,num,checked)+label
for(const k of kinds){
 const r=(depth,num,label,checked=false)=>row(k,depth,num,label,checked)
 const body=[r(0,1,'Parent'),r(0,2,'Target',true),r(0,3,'Tail')].join('\n')
 const moved=[r(0,1,'Parent'),r(1,1,'Target',true),r(0,2,'Tail')].join('\n')
 // SV moves selected prefixes only: preserve the author's unselected marker.
 const sourceMoved=[r(0,1,'Parent'),r(1,1,'Target',true),r(0,3,'Tail')].join('\n')
 const blankSeparator=k==='task'?'\n':'\n\n'
 for(const [pos,offset] of [['head',0],['middle',3],['tail',6]]){
  choices.push({id:k+'-'+pos,k,body,text:'Target',offset,depth:0,tabs:[1],expect:moved,sourceExpect:sourceMoved,history:true})
  choices.push({id:k+'-first-'+pos,k,body,text:'Parent',offset,depth:0,tabs:[0],expect:body,clean:true})
 }
 const deepBody=[r(0,1,'Parent'),r(1,1,'Prior'),r(2,1,'Grand'),r(0,2,'Target',true),r(0,3,'Tail')].join('\n')
 function deep(d,label='Target'){const ordinal=d===1||d===2?2:1;return [r(0,1,'Parent'),r(1,1,'Prior'),r(2,1,'Grand'),r(d,ordinal,label,true),r(0,2,'Tail')].join('\n')}
 function sourceDeep(d,label='Target',blank=false){
  const ordinal=d===1||d===2?2:1
  // A first empty child cannot interrupt a nonempty parent's paragraph:
  // preserve one structural separator inserted by the planner at the deepest
  // move. It stays after the user fills the item; no automatic whitespace edit.
  return [r(0,1,'Parent'),r(1,1,'Prior'),r(2,1,'Grand')].join('\n')+
    (blank?blankSeparator:'\n')+r(d,ordinal,label,true)+'\n'+r(0,3,'Tail')
 }
 choices.push({id:k+'-deep-middle',k,body:deepBody,text:'Target',offset:3,depth:0,tabs:[1,2,3,3],expect:deep(3),sourceExpect:sourceDeep(3),history:true,undo:deep(2),sourceUndo:sourceDeep(2),sourceEarlierUndo:sourceDeep(1)})
 choices.push({id:k+'-nested-first',k,body:deepBody,text:'Prior',offset:2,depth:1,tabs:[1],expect:deepBody,clean:true})
 choices.push({id:k+'-blank-cleared',k,body,text:'Target',offset:0,setup:'clear',depth:0,tabs:[1],fill:'Filled',expect:moved.replace('Target','Filled'),sourceExpect:r(0,1,'Parent')+blankSeparator+r(1,1,'Filled',true)+'\n'+r(0,3,'Tail')})
 choices.push({id:k+'-blank-first',k,body,text:'Parent',offset:0,setup:'clear',depth:0,tabs:[0],fill:'Filled',expect:body.replace('Parent','Filled')})
 choices.push({id:k+'-blank-deep',k,body:deepBody,text:'Target',offset:0,setup:'clear',depth:0,tabs:[1,2,3,3],fill:'Filled',expect:deep(3,'Filled'),sourceExpect:sourceDeep(3,'Filled',true)})
 const enterBody=[r(0,1,'Parent'),r(0,2,'Target',true)].join('\n')
 choices.push({id:k+'-enter-empty',k,body:enterBody,text:'Target',offset:6,depth:0,setup:'enter',tabs:[1],fill:'Filled',expect:enterBody+'\n'+r(1,1,'Filled'),sourceExpect:enterBody+blankSeparator+r(1,1,'Filled')})
 // Explicit source empty marker (including terminal Markdown space) and its rich rendering.
 const emptyBody=[r(0,1,'Parent'),r(0,2,''),r(0,3,'Tail')].join('\n')
 choices.push({id:k+'-opened-empty',k,body:emptyBody,text:'',offset:0,emptyIndex:1,depth:0,tabs:[1],fill:'Filled',expect:[r(0,1,'Parent'),r(1,1,'Filled'),r(0,2,'Tail')].join('\n'),sourceExpect:r(0,1,'Parent')+blankSeparator+r(1,1,'Filled')+'\n'+r(0,3,'Tail')})
}
// The rich editor's code/table Tab paths must not become list moves.
choices.push({id:'code-control',k:'code',body:'- Parent\n\n  '+String.fromCharCode(96).repeat(3)+'text\n  CODE\n  '+String.fromCharCode(96).repeat(3)+'\n- Tail',text:'CODE',offset:2,control:true})
choices.push({id:'table-control',k:'table',body:'| AHEAD | BHEAD |\n| --- | --- |\n| ATEXT | BTEXT |',text:'ATEXT',offset:2,control:true})
for(const k of kinds){
 for(const [id,format] of [['bold',s=>'**'+s+'**'],['inline-code',s=>String.fromCharCode(96)+s+String.fromCharCode(96)]]){
  const body=[row(k,0,1,'Parent'),row(k,0,2,format('Target')),row(k,0,3,'Tail')].join('\n')
  const expect=[row(k,0,1,'Parent'),row(k,1,1,format('Target')),row(k,0,2,'Tail')].join('\n')
  choices.push({id:k+'-'+id+'-middle',k,body,text:'Target',offset:3,depth:0,tabs:[1],expect,sourceExpect:[row(k,0,1,'Parent'),row(k,1,1,format('Target')),row(k,0,3,'Tail')].join('\n'),history:true})
 }
}
if(kinds.includes('ol'))choices.push({id:'ol-authored-numbering',k:'ol',body:'7. Parent\n12. Target\n42. Tail',text:'Target',offset:3,depth:0,tabs:[1],expect:'7. Parent\n   1. Target\n42. Tail',sourceExpect:'7. Parent\n\n   12. Target\n42. Tail',authored:true})
const selected=choices.filter(c=>!filter.length||filter.includes(c.id))
const report={browser:'',cases:[],errors:[],external:[],excludedKnownS4}
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-tab-contract-')),notes=path.join(dir,'notes'), evidence=process.env.QA_EVIDENCE
let svc,browser,ctx
async function publish(){if(evidence)await fs.writeFile(evidence,JSON.stringify(report,null,2))}
try{
 await fs.mkdir(notes);await fs.writeFile(path.join(notes,'000-start.md'),bytes('Start document\n'))
 for(const m of modes)for(const c of selected)await fs.writeFile(path.join(notes,m+'-'+c.id+'.md'),bytes(prefix+c.body+suffix))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 report.port=cfg.server.port
 browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking','--disable-sync']});report.browser=browser.version()
 ctx=await browser.newContext({viewport:{width:1366,height:900}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true');else{window.tabEvents=[];document.addEventListener('keydown',e=>{if(!['Tab','Enter','Delete'].includes(e.key))return;const event={key:e.key,trusted:e.isTrusted,target:e.target?.tagName,activeBefore:document.activeElement?.tagName};window.tabEvents.push(event);setTimeout(()=>{event.defaultPrevented=e.defaultPrevented;event.activeAfter=document.activeElement?.tagName},0)},true)}})
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.waitForFunction(()=>document.querySelector('.lmd-editor')||document.querySelector('.sidebar'))
 const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');assertOk(r);return (await r.json()).docs;function assertOk(r){if(!r.ok)throw Error('Catalog '+r.status)}});await boot.close()
 for(const m of modes)for(const c of selected){
  const expectedBody=m==='sv'?(c.sourceExpect??c.expect):c.expect
  const undoBody=m==='sv'?(c.sourceUndo??c.undo??c.body):(c.undo??c.body)
  const p=await ctx.newPage(),title=m+'-'+c.id,file=path.join(notes,title+'.md'),original=prefix+c.body+suffix,rec={id:c.id,mode:m,steps:[],saves:[],violations:[],contentPuts:0,draftPuts:0}
  report.cases.push(rec);p.setDefaultTimeout(6000);p.on('pageerror',e=>report.errors.push(title+': '+e.message))
  const check=(pass,message)=>{if(!pass)rec.violations.push(message)}
  try{
   const id=docs.find(d=>d.path===title+'.md')?.docId;assert(id,'missing fixture')
   const url=new URL(svc.origin);url.searchParams.set('doc',id)
   rec.stage='open';const openStart=performance.now();await p.goto(url.href);await p.waitForFunction(n=>document.title===n,title);rec.openMs=Math.round(performance.now()-openStart)
   await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   if(m!=='wysiwyg')await p.getByRole('button',{name:names[m],exact:true}).click()
   const f=p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(fr=>fr.url().includes('/editor.html'))
   await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const scope=f.locator(m==='sv'?'textarea.vditor-sv:visible':'.vditor-'+m+' > .vditor-reset:visible')
   assert(await scope.evaluate(e=>e.isContentEditable || (e instanceof HTMLTextAreaElement&&!e.readOnly)),'fixture not editable')
   const contentUrl=svc.origin+'/api/docs/'+encodeURIComponent(id)+'/content',draftPrefix=svc.origin+'/api/docs/'+encodeURIComponent(id)+'/drafts/'
   const put=req=>req.method()==='PUT'&&req.url()===contentUrl
   p.on('request',req=>{if(put(req))rec.contentPuts++;if(req.method()==='PUT'&&req.url().startsWith(draftPrefix))rec.draftPuts++})
   const initialStat=await fs.stat(file,{bigint:true})
   const orderedDom=()=>scope.evaluate(el=>{
    if(el instanceof HTMLTextAreaElement)return []
    const rows=[]
    for(const ol of el.querySelectorAll('ol')){
     let ordinal=ol.start,step=ol.reversed?-1:1
     const items=Array.from(ol.children).filter(x=>x.tagName==='LI').map(li=>{
      if(li.hasAttribute('value'))ordinal=li.value
      const label=li.cloneNode(true);label.querySelectorAll('ul,ol,input,wbr').forEach(x=>x.remove())
      const item={text:label.textContent.replaceAll('\u200b','').trim(),ordinal,marker:li.getAttribute('data-marker'),nativeValue:li.getAttribute('value'),style:getComputedStyle(li).listStyleType,markerContent:getComputedStyle(li,'::marker').content}
      ordinal+=step;return item
     })
     rows.push({nested:!!ol.closest('li'),start:ol.start,items})
    }
    return rows
   })
   const snapshot=()=>scope.evaluate((el,k)=>{
    const active=document.activeElement,s=getSelection(), n=s?.anchorNode
    if(el instanceof HTMLTextAreaElement){
     const pos=el.selectionStart,from=el.value.lastIndexOf('\n',Math.max(0,pos-1))+1,end=el.value.indexOf('\n',pos)
     const line=el.value.slice(from,end<0?el.value.length:end),match=/^( *)([-+*]|\d+[.)]) +(\[[ xX]\] +)?/.exec(line)
     const before=match?line.slice(match[0].length,pos-from):line.slice(0,pos-from),after=line.slice(pos-from)
     return {focused:active===el,collapsed:pos===el.selectionEnd,depth:match?match[1].length/(k==='ol'?3:2):null,head:before,tail:after,line,position:pos,active:active?.tagName,value:el.value}
    }
    const e=n?.nodeType===1?n:n?.parentElement,li=e?.closest('li'),paneActive=active===el||el.contains(active)
    let depth=null,head=null,tail=null,label=null
    if(li&&n){
     depth=0;for(let owner=li.parentElement?.closest('li');owner;owner=owner.parentElement?.closest('li'))depth++
     const clean=frag=>{frag.querySelectorAll('ul,ol,input,wbr').forEach(x=>x.remove());return frag.textContent.replaceAll('\u200b','')}
     const a=document.createRange(),b=document.createRange();a.selectNodeContents(li);b.selectNodeContents(li)
     try{a.setEnd(n,s.anchorOffset);b.setStart(n,s.anchorOffset);head=clean(a.cloneContents());tail=clean(b.cloneContents());label=clean(li.cloneNode(true))}catch{}
    }
    return {focused:paneActive,collapsed:s?.isCollapsed,selectedText:s?.toString(),focusNode:s?.focusNode?.nodeName,focusOffset:s?.focusOffset,focusText:s?.focusNode?.textContent?.slice(0,160),depth,head,tail,label,taskCheckbox:!!li?.querySelector('input[type=checkbox]'),active:active?.tagName,anchor:n?.nodeName,anchorOffset:s?.anchorOffset,anchorText:n?.textContent?.slice(0,160),parent:e?.tagName,cell:e?.closest('td,th')?.textContent,pre:e?.closest('pre')?.textContent,dom:el.innerHTML.slice(0,12000)}
   },c.k)
   // Read the actual native SV render pane, not just lexical indentation or a
   // calculated parser mock. The empty item must really exist at the expected
   // depth BEFORE any text is filled in (a Setext heading is not a list).
   const previewWitness=async(stage,depth,labels,ordinal)=>{
    if(m!=='sv'||c.control)return
    const parents=depth===0?[]:/-(?:blank-deep|deep-middle)$/.test(c.id)?['Parent','Prior','Grand'].slice(0,depth):[c.setup==='enter'?'Target':'Parent']
    const checkArgs={depth,labels,parents,kind:c.k,ordinal}
    const read=({depth,labels,parents,kind,ordinal})=>{
     const pane=document.querySelector('.vditor-preview > .vditor-reset')
     if(!pane)return false
     const label=li=>{const clone=li.cloneNode(true);clone.querySelectorAll('ul,ol,input,wbr').forEach(n=>n.remove());return clone.textContent.replaceAll('\u200b','').trim()}
     for(const li of pane.querySelectorAll('li')){
      const text=label(li),ancestors=[];let up=li.parentElement?.closest('li')
      while(up){ancestors.unshift(label(up));up=up.parentElement?.closest('li')}
      if(!labels.includes(text)||ancestors.length!==depth||JSON.stringify(ancestors)!==JSON.stringify(parents))continue
      const list=li.parentElement
      if(list?.tagName!==(kind==='ol'?'OL':'UL'))continue
      const number=list.tagName==='OL'?list.start+[...list.children].filter(x=>x.tagName==='LI').indexOf(li):null
      if(ordinal!==undefined&&number!==ordinal)continue
      return {label:text,depth:ancestors.length,parents:ancestors,list:list.tagName,ordinal:number,task:!!li.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]'),html:li.outerHTML.slice(0,1200)}
     }
     return false
    }
    rec.previewWitnesses??=[]
    try{
     const h=await frame().waitForFunction(read,checkArgs,{timeout:4500});const evidence=await h.jsonValue();await h.dispose()
     rec.previewWitnesses.push({stage,...checkArgs,actual:evidence})
    }catch(e){
     rec.previewWitnesses.push({stage,...checkArgs,error:e.message,html:await frame().locator('.vditor-preview > .vditor-reset').innerHTML().catch(()=>null)})
     check(false,stage+': actual SV preview did not contain the expected list hierarchy')
    }
   }
   const place=async()=>{
    if(m==='sv'){await scope.click();await scope.evaluate((e,x)=>{let i;if(x.emptyIndex!==undefined){const lines=e.value.split('\n');let n=0,j=0;for(const l of lines){if(/^(?:[-+*]|\d+[.)]) /.test(l)){if(j++===x.emptyIndex){i=n+l.length;break}}n+=l.length+1}}else{i=e.value.indexOf(x.text)+x.offset}if(i===undefined||i<0)throw Error('missing point');e.setSelectionRange(i,i)},c);return}
    if(c.k==='code'){
     const block=scope.locator('[data-type=code-block]').first(),preview=block.locator('pre.vditor-wysiwyg__preview:visible,pre.vditor-ir__preview:visible')
     if(await preview.count())await preview.click()
    }
    if(c.emptyIndex!==undefined){const root=scope.locator(':scope > ol, :scope > ul').first();await root.locator(':scope > li').nth(c.emptyIndex).click({position:{x:20,y:8}});return}
    const xy=await scope.evaluate((el,[t,o])=>{const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=walk.nextNode();n;n=walk.nextNode()){const i=n.data.indexOf(t);if(i<0)continue;const r=document.createRange(),at=i+o,left=o<t.length;r.setStart(n,left?at:at-1);r.setEnd(n,left?at+1:at);const b=r.getBoundingClientRect();if(b.width>0&&b.height>0)return [left?b.left+.1:b.right-.1,b.top+b.height*.5]}throw Error('missing visible token '+t)},[c.text,c.offset])
    const box=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(box.x+xy[0],box.y+xy[1])
   }
   async function save(stage,expected,clean=false){
    rec.stage=stage
    const row={stage,clean};rec.saves.push(row)
    const prior=rec.contentPuts
    // Record either the exact matching PUT outcome or a positive no-change acknowledgement.
    // A timeout is always a failure; a no-change response fails a changed-case oracle.
    const waitResponse=p.waitForResponse(r=>put(r.request()),{timeout:15000}).then(r=>({kind:'response',r})).catch(e=>({kind:'timeout',error:e.message}))
    const waitNoop=p.getByText('原文件已是最新版本',{exact:true}).waitFor({timeout:15000}).then(()=>({kind:'no-write'})).catch(e=>({kind:'timeout',error:e.message}))
    const started=performance.now();await p.keyboard.press('Control+s');const outcome=await Promise.race([waitResponse,waitNoop])
    row.kind=outcome.kind;if(outcome.kind==='response'){
     const r=outcome.r;row.status=r.status()
     check(await r.finished()===null,stage+': incomplete original PUT response')
     row.requestText=r.request().postDataJSON()?.text
     check(!clean,stage+': unexpected write for structural boundary')
     check(r.ok(),stage+': original PUT rejected')
     check(typeof row.requestText==='string'&&(await fs.readFile(file)).equals(bytes(row.requestText)),stage+': PUT payload not identical to disk bytes')
     check(rec.contentPuts===prior+1,stage+': wrong number of original PUTs')
    }else if(outcome.kind==='no-write'){check(clean,stage+': no-change acknowledgement for expected structural edit')}
    else{row.error=outcome.error;check(false,stage+': no save response or no-change acknowledgement')}
    if(clean){await p.waitForTimeout(cfg.save.draftDelayMs+100);check(rec.contentPuts===0&&rec.draftPuts===0,stage+': boundary issued content/draft PUT');check((await fs.stat(file,{bigint:true})).mtimeNs===initialStat.mtimeNs,stage+': boundary changed mtime')}
    const b=await fs.readFile(file),text=decode(b);row.disk=text;row.ms=Math.round(performance.now()-started)
    check(b.equals(bytes(text)),stage+': BOM/CRLF changed')
    // Ordered source numbering is author syntax and is not the rendered ordinal.
    // Rich direct indent may preserve the untouched '3. Tail' or normalize it to
    // '2. Tail'; verify the top-level OL/native ordinal separately. No free-form
    // normalization is allowed for any other line, marker, or body content.
    const exact=canonical(prefix+expected+suffix)
    const allowed=[exact]
    if(m!=='sv'&&c.authored){const tail=rec.orderedBefore?.find(x=>!x.nested)?.items.find(i=>i.text==='Tail');if(tail?.marker&&/^\d+[.)]$/.test(tail.marker))allowed.push(exact.replace('42. Tail',tail.marker+' Tail'))}
    if(m!=='sv'&&c.k==='ol'&&expected.includes('\n2. Tail'))allowed.push(exact.replace('\n2. Tail','\n3. Tail'))
    check(m==='sv'?text===prefix+expected+suffix:allowed.includes(canonical(text)),stage+': exact document mismatch')
    return text
   }
   rec.stage='locate';await place();rec.initial=await snapshot();if(c.k==='ol'&&m!=='sv')rec.orderedBefore=await orderedDom()
   if(c.control){
    rec.stage='control';await p.keyboard.press('Tab');await p.waitForTimeout(180);rec.steps.push(await snapshot())
    const a=rec.initial,b=rec.steps[0]
    check(b.focused,'code/table lost focus on Tab')
    if(c.k==='code') {
     const expected=c.body.replace('CODE','CO\tDE')
     await save('control code save',expected)
    }else if(m==='sv')await save('source table save',c.body.replace('ATEXT','AT\tEXT'))
    else{check(b.cell==='BTEXT','table Tab should move to next cell');await save('clean table navigation',c.body,true)}
   }else{
    check(rec.initial.focused&&rec.initial.collapsed&&rec.initial.depth===c.depth,'initial caret not in expected list item/depth')
    if(c.text){check(rec.initial.head?.endsWith(c.text.slice(0,c.offset))&&rec.initial.tail?.startsWith(c.text.slice(c.offset)),'locator missed expected initial logical caret')}
    rec.stage='setup';if(c.setup==='clear'){for(let i=0;i<c.text.length;i++)await p.keyboard.press('Shift+ArrowRight');await p.keyboard.press('Delete')}
    if(c.setup==='enter'){await p.keyboard.press('Enter');if(m==='sv')await p.keyboard.type(marker(c.k,3))}
    await p.waitForTimeout(180);rec.preTab=await snapshot()
    if(c.emptyIndex!==undefined&&c.k==='task'&&m!=='sv')check(rec.preTab.taskCheckbox,'stored empty task not rendered as a checkbox before Tab')
    if(c.emptyIndex!==undefined||c.setup){check(rec.preTab.focused&&rec.preTab.collapsed,'blank setup did not leave focused collapsed caret');check(rec.preTab.depth===c.depth,'blank setup not in expected list item')}
    for(const targetDepth of c.tabs){
     rec.stage='tab';await p.keyboard.press('Tab');await p.waitForTimeout(180)
     const current=await snapshot();current.expectedDepth=targetDepth;rec.steps.push(current)
     check(current.focused,'Tab lost editor focus')
     check(current.collapsed||current.selectedText?.replaceAll('\u200b','')==='', 'Tab selected real text instead of preserving a logical caret')
     check(current.depth===targetDepth,'Tab expected depth '+targetDepth+' but got '+current.depth)
     if(!c.setup&&c.text)check(current.head?.endsWith(c.text.slice(0,c.offset))&&current.tail?.startsWith(c.text.slice(c.offset)),'Tab moved logical caret or list label')
     const empty=c.setup||c.emptyIndex!==undefined
     const labels=empty?(c.k==='task'?['','[ ]','[x]','[X]']:['']):[c.text]
     await previewWitness('after Tab before filling: '+rec.steps.length,targetDepth,labels,c.authored?12:undefined)
    }
    if(c.fill){rec.stage='fill';await p.keyboard.type(c.fill,{delay:15});await p.waitForTimeout(180);rec.filled=await snapshot();await previewWitness('after filling',c.tabs.at(-1),[c.fill])}
    const disk=await save('initial save',expectedBody,!!c.clean)
    if(c.k==='ol'&&m!=='sv'){
     rec.orderedAfter=await orderedDom()
     // Direct root siblings must still share one list and an uninterrupted
     // visual ordinal. Nonconsecutive authored markers must not become new lists.
     if(c.tabs.at(-1)>c.depth&&!c.authored){
      const second=c.setup==='enter'?'Target':'Tail'
      const top=rec.orderedAfter.find(x=>!x.nested&&x.items.some(i=>i.text==='Parent')&&x.items.some(i=>i.text===second))
      check(!!top&&top.items.length===2&&top.items[0].text==='Parent'&&top.items[0].ordinal===1&&top.items[1].text===second&&top.items[1].ordinal===2,'top-level rendered ordered list numbering/structure broken')
     }
     if(c.authored){
      const top=rec.orderedAfter.find(x=>!x.nested&&x.items.some(i=>i.text==='Parent')&&x.items.some(i=>i.text==='Tail'))
      check(!!top&&top.items.find(i=>i.text==='Tail').ordinal===8,'authored numbering broke rendered ordinal')
     }
    }
    if(c.history&&!rec.violations.length){
     // Probe typing immediately after Tab (no selection repair or refocus).
     // A zero-width native range may represent the same logical caret; a
     // trusted inserted character must nevertheless land at the exact point.
     rec.beforeProbe=await snapshot();await p.keyboard.type('X',{delay:15});await p.waitForTimeout(180);rec.afterProbe=await snapshot()
     const typed=expectedBody.replace(c.text,c.text.slice(0,c.offset)+'X'+c.text.slice(c.offset))
     await save('typed-caret witness',typed)
     await p.keyboard.press('Control+z');await p.waitForTimeout(200);await save('undo caret witness',expectedBody)
     await p.keyboard.press('Control+z');await p.waitForTimeout(200);await save('undo structural move',undoBody)
     if(m==='sv'&&c.sourceEarlierUndo){
      await p.keyboard.press('Control+z');await p.waitForTimeout(200);await save('undo second structural move',c.sourceEarlierUndo)
      await p.keyboard.press('Control+z');await p.waitForTimeout(200);await save('undo all structural moves',c.body)
      await p.keyboard.press('Control+y');await p.waitForTimeout(200);await save('redo first structural move',c.sourceEarlierUndo)
      await p.keyboard.press('Control+y');await p.waitForTimeout(200);await save('redo second structural move',undoBody)
     }
     await p.keyboard.press('Control+y');await p.waitForTimeout(200);await save('redo structural move',expectedBody)
     await p.keyboard.press('Control+y');await p.waitForTimeout(200);await save('redo caret witness',typed)
    }
    if(!rec.violations.length){
     rec.keys=await frame().evaluate(()=>window.tabEvents)
     await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
     await p.getByRole('button',{name:names.sv,exact:true}).click()
     const ta=p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
     check(await ta.inputValue()===decode(await fs.readFile(file)),'reopen source does not match saved disk text');rec.reopened=true
     if(m==='sv'){
      const reopenedLabel=c.fill??(c.history?c.text.slice(0,c.offset)+'X'+c.text.slice(c.offset):c.text)
      await previewWitness('reopened source render',c.tabs.at(-1),[reopenedLabel],c.authored?12:undefined)
     }
    }
   }
   rec.keys??=await frame().evaluate(()=>window.tabEvents);check(rec.keys.some(e=>e.key==='Tab'&&e.trusted),'missing real trusted Tab event')
  }catch(e){rec.error=String(e.message);rec.violations.push('fixture exception at '+rec.stage)}
  finally{rec.actual=decode(await fs.readFile(file));rec.pass=rec.violations.length===0;await p.close();console.log(title,rec.pass?'PASS':JSON.stringify({violations:rec.violations,error:rec.error,actual:rec.actual}));await publish()}
 }
}finally{await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await svc?.close().catch(()=>{});await fs.rm(dir,{recursive:true,force:true});await publish()}
assert(report.cases.length,'empty executed Tab contract')
assert.equal(report.errors.length,0,report.errors.join(';'));assert.equal(report.external.length,0);assert(report.cases.every(x=>x.pass),'Tab contract failed')
