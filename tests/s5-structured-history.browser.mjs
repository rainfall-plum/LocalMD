// S5 structured cross-mode native history. No direct editor/history mutation.
// Test selection coordinates are installed only after a real click; all edits,
// mode changes, undo/redo and saves use real native keyboard or UI controls.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const modeNames=Object.keys(names),F=String.fromCharCode(96).repeat(3)
const beforeGuard='KeepBefore\n\n',afterGuard='\n\nKeepAfter\n'
const doc=body=>beforeGuard+body+afterGuard
const point=(owner,token,offset,parentPath=[],occurrence=1,blockIndex)=>({owner,token,offset,parentPath,occurrence,blockIndex})
const cursor=p=>({anchor:p,focus:p})
const list=(token,offset,parentPath=[])=>point('list',token,offset,parentPath)
const code=(token,offset,occurrence=1,blockIndex)=>point('code',token,offset,[],occurrence,blockIndex)
const para=(token,offset)=>point('paragraph',token,offset)
const empty=(line,parentPath=[])=>({owner:'list',empty:true,line,parentPath})
const cases=[]
const add=(id,body,edited,before,after,keys,extra={})=>cases.push({id,source:doc(body),edited:doc(edited),before,after,keys,expectation:'replay',...extra})
add('ul-tab','- Parent\n- Target\n- Tail','- Parent\n  - Target\n- Tail',cursor(list('Target',3)),cursor(list('Target',3,['Parent'])),['Tab'])
add('ul-shift-tab','- Parent\n  - Target\n- Tail','- Parent\n- Target\n- Tail',cursor(list('Target',3,['Parent'])),cursor(list('Target',3)),['Shift+Tab'])
add('task-tab','- [ ] Parent\n- [X] Target\n- [ ] Tail','- [ ] Parent\n  - [X] Target\n- [ ] Tail',cursor(list('Target',3)),cursor(list('Target',3,['Parent'])),['Tab'])
add('task-shift-tab','- [ ] Parent\n  - [X] Target\n- [ ] Tail','- [ ] Parent\n- [X] Target\n- [ ] Tail',cursor(list('Target',3,['Parent'])),cursor(list('Target',3)),['Shift+Tab'])
add('ol-tab','1. Parent\n   1. Prior\n2. Target','1. Parent\n   1. Prior\n   2. Target',cursor(list('Target',3)),cursor(list('Target',3,['Parent'])),['Tab'])
add('ol-shift-tab','1. Parent\n   1. Prior\n   2. Target','1. Parent\n   1. Prior\n2. Target',cursor(list('Target',3,['Parent'])),cursor(list('Target',3)),['Shift+Tab'],{richEdited:doc('1. Parent\n   1. Prior\n1. Target')})
add('ul-deep','- Parent\n  - Prior\n    - Grand\n- Target\n- Tail','- Parent\n  - Prior\n    - Grand\n      - Target\n- Tail',cursor(list('Target',3)),cursor(list('Target',3,['Parent','Prior','Grand'])),['Tab','Tab','Tab','Tab'],{historySteps:[
 {source:doc('- Parent\n  - Prior\n    - Grand\n  - Target\n- Tail'),selection:cursor(list('Target',3,['Parent']))},
 {source:doc('- Parent\n  - Prior\n    - Grand\n    - Target\n- Tail'),selection:cursor(list('Target',3,['Parent','Prior']))},
 {source:doc('- Parent\n  - Prior\n    - Grand\n      - Target\n- Tail'),selection:cursor(list('Target',3,['Parent','Prior','Grand']))}
]})
add('ol-deep','1. Parent\n   1. Prior\n      1. Grand\n2. Target','1. Parent\n   1. Prior\n      1. Grand\n         1. Target',cursor(list('Target',3)),cursor(list('Target',3,['Parent','Prior','Grand'])),['Tab','Tab','Tab','Tab'],{historySteps:[
 {source:doc('1. Parent\n   1. Prior\n      1. Grand\n   2. Target'),selection:cursor(list('Target',3,['Parent']))},
 {source:doc('1. Parent\n   1. Prior\n      1. Grand\n      2. Target'),selection:cursor(list('Target',3,['Parent','Prior']))},
 {source:doc('1. Parent\n   1. Prior\n      1. Grand\n         1. Target'),selection:cursor(list('Target',3,['Parent','Prior','Grand']))}
]})
add('task-empty-tab','- [ ] Parent\n  - [ ] Prior\n- [ ] \n- [ ] Tail','- [ ] Parent\n  - [ ] Prior\n  - [ ] \n- [ ] Tail',cursor(empty('- [ ] ')),cursor(empty('  - [ ] ',['Parent'])),['Tab'],{requiresCheckbox:true})
add('ul-empty-tab','- Parent\n  - Prior\n-\n- Tail','- Parent\n  - Prior\n  -\n- Tail',cursor(empty('-')),cursor(empty('  -',['Parent'])),['Tab'])
add('task-reverse-type','- [ ] Parent\n- [X] Target\n- [ ] Tail','- [ ] Parent\n- [X] TaX\n- [ ] Tail',{anchor:list('Target',6),focus:list('Target',2)},cursor(list('TaX',3)),['type:X'])
const fence=body=>F+'text\n'+body+'\n'+F
add('code-tab',fence('ONE\n    Target\nTHREE'),fence('ONE\n    Tar\tget\nTHREE'),cursor(code('Target',3)),cursor(code('Tar\tget',4)),['Tab'])
add('code-shift-tab',fence('ONE\n    Target\nTHREE'),fence('ONE\nTarget\nTHREE'),cursor(code('Target',3)),cursor(code('Target',3)),['Shift+Tab'])
add('code-repeat-type',fence('ONE\nTarget')+'\n\n'+fence('ONE\nTarget'),fence('ONE\nTarget')+'\n\n'+fence('ONE\nTarXget'),cursor(code('Target',3,2,1)),cursor(code('TarXget',4,1,1)),['type:X'])
add('code-backward-tab',fence('  ONE\n    Target\nTHREE'),fence('\t  ONE\n\t    Target\nTHREE'),{anchor:code('Target',3),focus:code('ONE',1)},{anchor:code('Target',3),focus:code('ONE',1)},['Tab'])
add('paragraph-span','FirstTarget\n\nSecondTarget','FirstXTarget',{anchor:para('SecondTarget',6),focus:para('FirstTarget',5)},cursor(para('FirstXTarget',6)),['type:X'])
// Unsupported structures are explicit capability probes, not required successes.
// A proved positive replay passes; a documented rejected action with unchanged
// state is separately classified. Silent no-action is never a replay pass.
add('quote','> QuoteTarget','> QuoteTarXget',cursor(point('quote','QuoteTarget',8)),cursor(point('quote','QuoteTarXget',9)),['type:X'],{expectation:'probe'})
const table='| Key    | Value |\n| ------ | ----- |\n| Target | Row   |'
add('table',table,table.replace('Target','TargXt'),{anchor:point('cell','Target',5),focus:point('cell','Target',4)},cursor(point('cell','TargXt',5)),['type:X'],{expectation:'probe'})
const fold='- '+String.fromCharCode(96)+'lmd:toggle'+String.fromCharCode(96)+' FoldOwner\n  - Target\n- Tail'
add('fold',fold,fold.replace('Target','TarXget'),cursor(list('Target',3,['FoldOwner'])),cursor(list('TarXget',4,['FoldOwner'])),['type:X'],{expectation:'probe',fold:true})
add('image','![Image](sample.png)\n\nImageTarget','![Image](sample.png)\n\nImageTarXget',cursor(para('ImageTarget',8)),cursor(para('ImageTarXget',9)),['type:X'],{expectation:'probe',image:true})

const filters={CASE:process.env.STRUCTURED_CASES?.split(',').filter(Boolean),START:process.env.STRUCTURED_STARTS?.split(',').filter(Boolean),DEST:process.env.STRUCTURED_DESTS?.split(',').filter(Boolean)}
const runTier=process.env.STRUCTURED_TIER||'all'
assert(['all','replay','probe'].includes(runTier))
assert(process.argv.length===2,'no CLI filters; set explicit structured filter variables')
const matrix=cases.flatMap(c=>modeNames.flatMap(start=>modeNames.filter(dest=>dest!==start).map(dest=>({...c,edited:start==='sv'?c.edited:(c.richEdited??c.edited),start,dest,runId:c.id+'-'+start+'-'+dest,saveBefore:start==='ir'}))))
const chosen=matrix.filter(c=>(!filters.CASE?.length||filters.CASE.includes(c.id))&&(!filters.START?.length||filters.START.includes(c.start))&&(!filters.DEST?.length||filters.DEST.includes(c.dest))&&(runTier==='all'||c.expectation===runTier))
assert(chosen.length,'empty test matrix')
const hash=b=>createHash('sha256').update(b).digest('hex')
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const out=process.env.QA_EVIDENCE;assert(out,'set QA_EVIDENCE to a new absolute evidence filename');await(await fs.open(out,'wx')).close()
const base=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-s5-structured-')),notes=path.join(base,'notes')
const report={commit:process.env.QA_COMMIT||'unlabelled',editorSha256:hash(await fs.readFile('dist/web/editor.html')),csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),chrome:'',runs:[],errors:[],external:[],filters,runTier,cleanup:{}}
let svc,browser,ctx
const publish=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const until=async(fn,label,ms=8000)=>{const t=Date.now()+ms;do{const v=await fn();if(v)return v;await sleep(60)}while(Date.now()<t);throw Error('timed out: '+label)}
// Source coordinate is exact UTF-16 from the authored fixture, never derived
// from a returned product selection. For an empty item, the exact marker row
// itself identifies the caret immediately after its authored syntax.
function sourceOffset(source,s){
 if(s.empty){
  const positions=[];let at=0
  for(const line of source.split('\n')){if(line===s.line)positions.push(at+line.length);at+=line.length+1}
  assert.equal(positions.length,1,'fixture empty marker not unique');return positions[0]
 }
 let at=-1;for(let i=0;i<s.occurrence;i++){at=source.indexOf(s.token,at+1);assert(at>=0,'missing exact source occurrence')}
 assert(at>=0,'fixture token not found: '+s.token);return at+s.offset
}
// Test-only selection locator/semantic oracle. Uses visible browser DOM,
// not Vditor or product source projection helpers. Native WBR boundaries
// may split a text node: logical offsets are checked, not node identity.
function richPoint(el,params){
 const visible=e=>e.getClientRects().length>0
 const clean=frag=>{
  frag.querySelectorAll('ul,ol,input,wbr,button,[data-lmd-fold-body],[data-lmd-fold-token],.vditor-ir__marker--heading').forEach(n=>n.remove())
  return frag.textContent.replaceAll('\u200b','')
 }
 const label=e=>clean(e.cloneNode(true)).trim().replace(/^lmd:toggle\s*/, '')
 const textNodes=(owner,kind)=>{
  const result=[],walker=document.createTreeWalker(owner,NodeFilter.SHOW_TEXT)
  for(let n=walker.nextNode();n;n=walker.nextNode()){
   const e=n.parentElement
   if(kind==='list'&&e.closest('li')!==owner)continue
   if(e.closest('button,[contenteditable=false],.vditor-ir__marker--heading'))continue
   result.push(n)
  }
  return result
 }
 function find(spec){
  let owners
  switch(spec.owner){
   case 'list':owners=[...el.querySelectorAll('li')];break
   case 'code':{
    const blocks=[...el.querySelectorAll('[data-type="code-block"]')]
    owners=(spec.blockIndex===undefined?blocks:[blocks[spec.blockIndex]]).filter(Boolean).map(b=>b.querySelector('pre.vditor-wysiwyg__pre > code,pre.vditor-ir__marker--pre > code')).filter(Boolean);break
   }
   case 'paragraph':owners=[...el.querySelectorAll(':scope > p')];break
   case 'quote':owners=[...el.querySelectorAll('blockquote p')];if(!owners.length)owners=[...el.querySelectorAll('blockquote')];break
   case 'cell':owners=[...el.querySelectorAll('td,th')];break
   default:throw Error('unknown owner '+spec.owner)
  }
  let seen=0
  for(const owner of owners){
   if(!visible(owner))continue
   const parents=[]
   if(spec.owner==='list'){
    let p=owner.parentElement?.closest('li')
    while(p){parents.unshift(label(p));p=p.parentElement?.closest('li')}
    if(JSON.stringify(parents)!==JSON.stringify(spec.parentPath))continue
   }
   const nodes=textNodes(owner,spec.owner),text=nodes.map(n=>n.data.replaceAll('\u200b','')).join('')
   if(spec.empty){
    if(text.trim()&&!/^\[[ xX]\]$/.test(text.trim()))continue
    // Native caret after checkbox/zero-width placeholder, before nested child.
    let n=nodes.at(-1)
    return {owner,node:n??owner,offset:n?.length??owner.childNodes.length,logical:text.length,parents,text,box:owner.getBoundingClientRect(),checkbox:!!owner.querySelector(':scope > input[type=checkbox],:scope > p > input[type=checkbox]'),checked:owner.querySelector(':scope > input[type=checkbox],:scope > p > input[type=checkbox]')?.checked}
   }
   let from=0
   while(from<=text.length){
    const at=text.indexOf(spec.token,from);if(at<0)break
    from=at+Math.max(1,spec.token.length)
    if(spec.blockIndex===undefined&&++seen!==spec.occurrence)continue
    let offset=at+spec.offset,index=offset
    for(const n of nodes){
     const value=n.data.replaceAll('\u200b','')
     if(index<=value.length){
      let j=0,k=0
      while(j<n.length&&k<index){if(n.data[j]!=='\u200b')k++;j++}
      const range=document.createRange()
      const left=j<n.length
      range.setStart(n,left?j:Math.max(0,j-1));range.setEnd(n,left?j+1:j)
      const rect=range.getBoundingClientRect(),box=rect.width&&rect.height?rect:owner.getBoundingClientRect()
      return {owner,node:n,offset:j,logical:offset,parents,text,box,checkbox:!!owner.querySelector(':scope > input[type=checkbox],:scope > p > input[type=checkbox]'),checked:owner.querySelector(':scope > input[type=checkbox],:scope > p > input[type=checkbox]')?.checked}
     }
     index-=value.length
    }
   }
  }
  throw Error('visible logical point missing: '+JSON.stringify(spec))
 }
 const a=find(params.selection.anchor),b=find(params.selection.focus),s=getSelection()
 if(params.action==='point')return [a.box.left+Math.min(Math.max(a.box.width/2,1),15),a.box.top+Math.max(a.box.height/2,1)]
 if(params.action==='place'){s.setBaseAndExtent(a.node,a.offset,b.node,b.offset)}
 const actual=(expected,node,offset)=>{
  if(!node||!expected.owner.contains(node))return {inside:false}
  try{
   const r=document.createRange();r.selectNodeContents(expected.owner);r.setEnd(node,offset)
   const got=clean(r.cloneContents()).length
   return {inside:true,got,want:expected.logical,parentPath:expected.parents,empty:expected.text.trim()==='',checkbox:expected.checkbox,checked:expected.checked}
  }catch{return {inside:false}}
 }
 const anchor=actual(a,s.anchorNode,s.anchorOffset),focus=actual(b,s.focusNode,s.focusOffset)
 const active=document.activeElement,focused=active===el||el.contains(active)
 return {focused,anchor,focus,selected:s.toString().replaceAll('\u200b',''),collapsed:s.isCollapsed,
  ok:focused&&anchor.inside&&focus.inside&&anchor.got===anchor.want&&focus.got===focus.want}
}
try{
 await fs.mkdir(notes);await fs.writeFile(path.join(notes,'Lobby.md'),'# Lobby\n')
 await fs.writeFile(path.join(notes,'sample.png'),await sharp({create:{width:20,height:10,channels:3,background:'#537c70'}}).png().toBuffer())
 for(const c of chosen)await fs.writeFile(path.join(notes,c.runId+'.md'),bytes(c.source))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa-structure',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(base,'state'),imageDir:path.join(base,'images')});cfg.lan.sharesFile=path.join(base,'shares.yaml')
 cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg';Object.assign(cfg.save,{mode:'manual',draftDelayMs:200,draftMaxWaitMs:450})
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1440,height:960}});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{
  if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true')
  const qa=window.qaStructure={instance:crypto.randomUUID(),events:[],messages:[]}
  for(const type of ['keydown','beforeinput','input','pointerdown'])addEventListener(type,e=>qa.events.push({type,key:e.key,input:e.inputType,data:e.data,trusted:e.isTrusted,target:e.target?.tagName}),true)
  const raw=MessagePort.prototype.postMessage
  MessagePort.prototype.postMessage=function(m,...rest){
   if(m&&['historyChange','historyReceipt','change','state'].includes(m.type))qa.messages.push({type:m.type,requestId:m.requestId,domain:m.domain??m.history?.domain,accepted:m.accepted,reason:m.reason,before:m.before,next:m.next,value:m.type==='change'?m.value:undefined})
   return raw.apply(this,[m,...rest])
  }
 })
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const catalog=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return (await r.json()).docs});await boot.close()
 for(const c of chosen){
  const p=await ctx.newPage(),file=path.join(notes,c.runId+'.md'),row={id:c.runId,scenario:c.id,start:c.start,dest:c.dest,expectation:c.expectation,source:c.source,edited:c.edited,saveBefore:c.saveBefore,stage:'open',pass:false,outcome:'failure',writes:[],actions:[],receipts:[],saves:[]}
  report.runs.push(row);p.setDefaultTimeout(8000);p.on('pageerror',e=>report.errors.push(c.runId+': '+e.message))
  const target=catalog.find(d=>d.path===c.runId+'.md');assert(target,'fixture not catalogued')
  const apiPath='/api/docs/'+encodeURIComponent(target.docId),stamp=(await fs.stat(file,{bigint:true})).mtimeNs
  let mode=c.start,persisted=c.source
  const f=p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(fr=>fr.url().includes('/editor.html')),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const pane=()=>f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
  const button=m=>p.getByRole('button',{name:names[m],exact:true})
  const modeTo=async m=>{
   if(await frame().evaluate(()=>document.documentElement.dataset.mode)!==m)await button(m).click()
   await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();mode=m;await pane().waitFor()
   assert(await pane().evaluate(e=>e instanceof HTMLTextAreaElement?!e.readOnly&&!e.disabled:e.isContentEditable),'editable mode required')
  }
  const api=async()=>{const r=await p.request.get(svc.origin+apiPath);assert(r.ok());return r.json()}
  const writes=kind=>row.writes.filter(x=>x.kind===kind).length
  p.on('request',q=>{const u=new URL(q.url());if(q.method()==='PUT'&&u.origin===svc.origin&&(u.pathname===apiPath+'/content'||u.pathname.startsWith(apiPath+'/drafts/')))row.writes.push({kind:u.pathname.endsWith('/content')?'content':'draft',text:q.postDataJSON()?.text})})
  const currentDraft=async()=>{const s=await api();return s.drafts?.map(x=>x.text)??[]}
  const ensureDraft=async(source,label)=>{if(source!==persisted)await until(async()=> (await currentDraft()).includes(source),label)}
  const disk=async()=>assert.deepEqual(await fs.readFile(file),bytes(persisted),'unexpected physical original modification')
  const activateCode=async selection=>{
   if(mode==='sv'||selection.anchor.owner!=='code')return
   const block=pane().locator('[data-type="code-block"]').nth(selection.anchor.blockIndex??0)
   const preview=block.locator('pre.vditor-wysiwyg__preview:visible,pre.vditor-ir__preview:visible')
   if(await preview.count())await preview.click()
   await block.locator('pre.vditor-wysiwyg__pre:visible > code,pre.vditor-ir__marker--pre:visible > code').first().waitFor()
  }
  // Source textarea offsets alone cannot prove that a bare or explicit empty
  // marker is a real list item. Observe the actual SV preview hierarchy too.
  const sourceListPreview=async spec=>{
   if(mode!=='sv'||spec.anchor.owner!=='list'||spec.focus.owner!=='list')return
   const h=await frame().waitForFunction(spec=>{
    const pane=document.querySelector('.vditor-preview > .vditor-reset');if(!pane)return false
    const label=li=>{const clone=li.cloneNode(true);clone.querySelectorAll('ul,ol,input,wbr,[data-lmd-fold-token],button').forEach(n=>n.remove());return clone.textContent.replaceAll('\u200b','').trim().replace(/^lmd:toggle\s*/,'')}
    function find(s){
     for(const li of pane.querySelectorAll('li')){
      const text=label(li),parents=[];let up=li.parentElement?.closest('li')
      while(up){parents.unshift(label(up));up=up.parentElement?.closest('li')}
      if(JSON.stringify(parents)!==JSON.stringify(s.parentPath))continue
      if(s.empty?text!==''&&!/^\[[ xX]\]$/.test(text):!text.includes(s.token))continue
      return {text,parents,empty:s.empty??false,checkbox:!!li.querySelector(':scope > input[type=checkbox],:scope > p > input[type=checkbox]'),checked:li.querySelector(':scope > input[type=checkbox],:scope > p > input[type=checkbox]')?.checked,ordinal:li.parentElement.tagName==='OL'?li.parentElement.start+[...li.parentElement.children].filter(e=>e.tagName==='LI').indexOf(li):null,html:li.outerHTML.slice(0,1000)}
     }
    }
    const anchor=find(spec.anchor),focus=find(spec.focus);return anchor&&focus?{anchor,focus}:false
   },spec,{timeout:5500})
   const actual=await h.jsonValue();await h.dispose()
   if(c.id.startsWith('task-')&&!spec.anchor.empty)assert(actual.anchor.checkbox&&actual.anchor.checked===true&&actual.focus.checkbox&&actual.focus.checked===true,'source preview lost task checkbox state')
   row.preview??=[];row.preview.push(actual)
  }
  const selection=async(spec,source,action='read')=>{
   if(mode==='sv'){
    const a=sourceOffset(source,spec.anchor),b=sourceOffset(source,spec.focus)
    if(action==='place'){await pane().click();await pane().evaluate((e,[a,b])=>e.setSelectionRange(Math.min(a,b),Math.max(a,b),a===b?'none':a>b?'backward':'forward'),[a,b])}
    const witness=await pane().evaluate((e,[a,b,source])=>({focused:document.activeElement===e,start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection,expected:[a,b],valueExact:e.value===source,ok:e.value===source&&document.activeElement===e&&e.selectionStart===Math.min(a,b)&&e.selectionEnd===Math.max(a,b)&&(a===b||e.selectionDirection===(a>b?'backward':'forward'))}),[a,b,source])
    await sourceListPreview(spec);return witness
   }
   if(action==='place'){
    await activateCode(spec)
    const coords=await pane().evaluate(richPoint,{action:'point',selection:spec}),bbox=await p.locator('iframe.lmd-editor').boundingBox()
    await p.mouse.click(bbox.x+coords[0],bbox.y+coords[1])
   }
   const witness=await pane().evaluate(richPoint,{action,selection:spec})
   if(c.id.startsWith('task-'))assert(witness.anchor.checkbox&&witness.focus.checkbox&&witness.anchor.checked===!c.requiresCheckbox&&witness.focus.checked===!c.requiresCheckbox,'rich task lost actual checked/unchecked checkbox state')
   return witness
  }
  const hostWire=()=>p.evaluate(()=>window.qaStructure.messages)
  const editorTrace=()=>frame().evaluate(()=>window.qaStructure)
  const settled=()=>p.waitForTimeout(cfg.save.draftDelayMs+350)
  const guard=()=>f.locator('#guard').isVisible()
  async function save(source,label){
   row.stage='save '+label;const prior=writes('content')
   if(source===persisted){await p.keyboard.press('Control+s');await settled();assert.equal(writes('content'),prior);await disk();row.saves.push({label,status:'no-change',sha:hash(await fs.readFile(file))});return}
   const [response]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname===apiPath+'/content',{timeout:15000}),p.keyboard.press('Control+s')])
   assert(response.ok());assert.equal(await response.finished(),null);assert.equal(response.request().postDataJSON()?.text,source);assert.deepEqual(await fs.readFile(file),bytes(source));assert.equal(writes('content'),prior+1)
   persisted=source;row.saves.push({label,status:response.status(),sha:hash(await fs.readFile(file)),exact:true})
  }
  const explicitTip=async()=>{
   const text=await frame().locator('.vditor-tip:visible,#guard:visible').allTextContents().catch(()=>[])
   return text.find(t=>/历史.*(?:选区|操作|恢复)|原文未修改|无法确认|不支持/.test(t))??''
  }
  async function replay(direction,from,to,expectedSpec){
   row.stage=direction
   const start=(await hostWire()).length,prior=writes('content'),draftPuts=writes('draft'),priorDraft=await currentDraft()
   const beforeTrace=await editorTrace()
   const oldCount=beforeTrace.events.length
   await p.keyboard.press(direction==='undo'?'Control+z':'Control+y')
   // Receipt or explicit rejected action is inspected; a silent absence is
   // never an undo success. Wait beyond native batching and normal response.
   let response,tip=''
   const limit=Date.now()+3400
   do{
    const slice=(await hostWire()).slice(start)
    response=slice.find(e=>e.type==='historyReceipt')
    tip=await explicitTip()
    if(response||tip)break
    await sleep(80)
   }while(Date.now()<limit)
   await settled();tip=tip||await explicitTip();await disk();assert.equal(writes('content'),prior,'history touched original without Ctrl+S')
   const trace=await editorTrace()
   const keys=trace.events.slice(oldCount).filter(e=>e.type==='keydown'&&e.trusted)
   assert(keys.some(e=>e.key=== (direction==='undo'?'z':'y')),'missing trusted history key')
   const action={direction,from,to,receipt:response,tip,wire:(await hostWire()).slice(start),drafts:await currentDraft()}
   row.actions.push(action)
   if(!response?.accepted){
    assert.equal(writes('draft'),draftPuts,'rejected history emitted new draft write')
    assert.deepEqual(await currentDraft(),priorDraft,'rejected history changed durable draft')
    assert(!(trace.messages.slice(beforeTrace.messages.length).some(m=>m.type==='change')),'rejection emitted a canonical source change')
    // Internal denial alone is not a user-visible rejection explanation.
    return {kind:tip?'safe-reject':'missing',action}
   }
   const transport=(await editorTrace()).messages.findLast(e=>e.type==='historyChange'&&e.requestId===response.requestId)
   assert(transport&&transport.before===from&&transport.next===to&&transport.domain===response.domain,'wrong cross-mode history before/next or receipt')
   row.receipts.push({...response,before:transport.before,next:transport.next})
   await ensureDraft(to,'exact restored '+direction+' draft')
   assert.equal(await guard(),false,'history projection became blocked')
   const restored=await selection(expectedSpec,to)
   action.restored=restored;assert(restored.ok,'incorrect restored '+direction+' selection: '+JSON.stringify(restored))
   return {kind:'replay',action}
  }
  // A refused cross-mount capability may not poison subsequent native undo
  // in the current mode. Probe with a separate same-length character
  // replacement (also preserves table layout) and verify all source changes.
  async function afterRejectedNativeHistory(current){
   if(c.expectation!=='probe')return
   row.stage='native history after rejected cross replay'
   const q=current.selection.focus
   assert(q.token&&q.offset>0&&q.offset<=q.token.length)
   const at=sourceOffset(current.source,q),replacement=current.source.slice(0,at-1)+'Q'+current.source.slice(at)
   const before=writes('content'),states=[]
   async function local(expected,key,label){
    const count=(await editorTrace()).messages.length
    if(key==='replace'){await p.keyboard.press('Shift+ArrowLeft');await p.keyboard.type('Q')}
    else await p.keyboard.press(key)
    await settled()
    await until(async()=> (await editorTrace()).messages.slice(count).some(m=>m.type==='change'&&m.value===expected),'native '+label+' exact live source')
    await ensureDraft(expected,'native '+label+' exact draft')
    await disk();assert.equal(writes('content'),before,'native history implicitly saved original')
    states.push({label,source:expected})
   }
   await local(replacement,'replace','replacement')
   await local(current.source,'Control+z','undo')
   await local(replacement,'Control+y','redo')
   await local(current.source,'Control+z','restore')
   row.postRejectNativeHistory={pass:true,states}
  }
  try{
   await p.goto(svc.origin+'/?doc='+encodeURIComponent(target.docId));await p.waitForFunction(n=>document.title===n,c.runId);await ready();await modeTo(c.start)
   assert.equal(await guard(),false,'conversion protection unexpectedly blocks fixture')
   await disk();assert.equal(writes('content'),0)
   if(c.image&&mode!=='sv')await until(async()=>await pane().locator('img').first().evaluate(e=>e.naturalWidth>0),'actual local image')
   row.stage='initial selection';row.before=await selection(c.before,c.source,'place');assert(row.before.ok,'initial semantic caret/selection not exact: '+JSON.stringify(row.before))
   if(c.requiresCheckbox&&mode!=='sv')assert(row.before.anchor.checkbox&&row.before.focus.checkbox,'empty task must have actual checkbox')
   const initialTrace=await editorTrace()
   row.stage='native edit'
   const historyStates=[{source:c.source,selection:c.before}]
   if(c.historySteps){
    for(let i=0;i<c.keys.length;i++){
     const beforeBoundaryDraft=writes('draft'),beforeBoundaryChanges=(await editorTrace()).messages.filter(e=>e.type==='change').length
     await p.keyboard.press(c.keys[i]);await settled()
     const step=c.historySteps[Math.min(i,c.historySteps.length-1)]
     await ensureDraft(step.source,'exact legal nesting step '+(i+1))
     const actual=await selection(step.selection,step.source)
     assert(actual.ok,'nested Tab selection/ancestor changed at step '+(i+1))
     if(i<c.historySteps.length)historyStates.push(step)
     else{row.boundary={noDepthChange:true,selection:actual,draftPutsBefore:beforeBoundaryDraft,draftPutsAfter:writes('draft')};assert.equal(writes('content'),0);assert.equal(writes('draft'),beforeBoundaryDraft,'structural boundary created a draft');assert.equal((await editorTrace()).messages.filter(e=>e.type==='change').length,beforeBoundaryChanges,'structural boundary emitted a source change')}
    }
   }else{
    for(const k of c.keys){if(k.startsWith('type:'))await p.keyboard.type(k.slice(5),{delay:12});else await p.keyboard.press(k)}
    await settled();historyStates.push({source:c.edited,selection:c.after})
   }
   row.after=await selection(c.after,c.edited);assert(row.after.ok,'native command did not retain correct focus/semantic caret '+JSON.stringify(row.after))
   if(c.requiresCheckbox&&mode!=='sv')assert(row.after.anchor.checkbox,'moved empty task lost checkbox')
   await ensureDraft(c.edited,'exact native edit draft');await disk()
   row.nativeTrusted=(await editorTrace()).events.slice(initialTrace.events.length).filter(e=>e.type==='keydown'&&e.trusted)
   assert(row.nativeTrusted.length>0,'native edit events missing')
   if(c.saveBefore)await save(c.edited,'before history')
   row.stage='mode switch';await modeTo(c.dest);await settled();await disk()
   await ensureDraft(c.edited,'mode switch exact current draft')
   // Real pointer re-enters actual destination editing owner, not the
   // product's history selection or projection methods.
   if(c.image&&mode!=='sv')await until(async()=>await pane().locator('img').first().evaluate(e=>e.naturalWidth>0),'actual destination image')
   row.preHistory=await selection(c.after,c.edited,'place');assert(row.preHistory.ok)
   let current=historyStates.at(-1),undone=0
   for(let i=historyStates.length-2;i>=0;i--){
    const next=historyStates[i],outcome=await replay('undo',current.source,next.source,next.selection)
    if(outcome.kind!=='replay'){
     const rejected=await selection(current.selection,current.source)
     assert(rejected.ok,'rejected replay moved current selection')
     row.outcome=outcome.kind==='safe-reject'?'safe-reject':'missing-feedback'
     row.rejection={direction:'undo',kind:outcome.kind,tip:outcome.action.tip,selection:rejected,undone}
     // Explicit rejection proves safety, but it is not supported history.
     // Confirm no source/selection rollback and deliberately save/reopen
     // only the already-known current state, not an invented result.
     await ensureDraft(current.source,'unchanged current draft after rejection')
     await afterRejectedNativeHistory(current)
     await save(current.source,'safe current state')
     await p.reload();await ready();await modeTo('sv');assert.equal(await pane().inputValue(),current.source);await disk()
     row.reopened=current.source;row.pass=false
     break
    }
    undone++;current=next
   }
   if(undone===historyStates.length-1){
    if(c.saveBefore)await save(c.source,'after complete undo')
    else{assert.equal(writes('content'),0,'unsaved history must not write original');assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stamp)}
    for(let i=1;i<historyStates.length;i++){
     const next=historyStates[i],outcome=await replay('redo',current.source,next.source,next.selection)
     if(outcome.kind!=='replay'){row.outcome='partial-history';throw Error('Undo succeeded but redo rejected or missing')}
     current=next
    }
    await save(c.edited,'final redo')
    await p.reload();await ready();await modeTo('sv')
    assert.equal(await pane().inputValue(),c.edited,'reopen changed final source')
    await disk();row.reopened=c.edited;row.outcome='replay-pass';row.pass=true
   }
  }catch(e){row.failure=String(e.stack||e).slice(0,2000);row.pass=false;if(row.outcome!=='partial-history')row.outcome='failure';try{row.actualDrafts=await currentDraft();row.actualDisk=(await fs.readFile(file)).toString('utf8');row.actualTrace=await editorTrace();row.visible=await pane().evaluate(e=>e.value??e.innerHTML).catch(()=>null)}catch{}}
  finally{
   await p.close();await publish()
   console.log(JSON.stringify({id:row.id,expectation:row.expectation,pass:row.pass,outcome:row.outcome,stage:row.stage,failure:row.failure?.slice(0,600)}))
  }
 }
}finally{
 report.cleanup.pages=ctx?.pages().length??null;await ctx?.close();await browser?.close();await svc?.close()
 if(svc){const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(Number(new URL(svc.origin).port),'127.0.0.1',r));await new Promise(r=>sock.close(r));report.cleanup.portReleased=true}
 const resolved=await fs.realpath(base)
 if(path.dirname(resolved)===await fs.realpath(os.tmpdir())&&path.basename(resolved).startsWith('LocalMD-s5-structured-'))await fs.rm(resolved,{recursive:true,force:true,maxRetries:3})
 report.cleanup.fixtureRemoved=!(await fs.stat(base).catch(()=>null));await publish()
}
assert.equal(report.runs.length,chosen.length)
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
const bad=report.runs.filter(r=>r.expectation==='replay'?!r.pass:!r.pass&&(r.outcome!=='safe-reject'||!r.postRejectNativeHistory?.pass||!r.reopened))
assert.deepEqual(bad.map(x=>[x.id,x.outcome]),[],'missing or unsafe history actions; safe rejection never counted replay')
