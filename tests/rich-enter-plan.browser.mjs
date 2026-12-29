import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {chromium} from 'playwright'
import {build} from 'esbuild'
// Direct DOM plan/executor contract, deliberately separate from the real app
// keyboard regressions in smart-lists/heading-split/fold-fresh-title.
const api=(await build({stdin:{contents:`export {planSoftListBreak,executeSoftListBreak,planContinuationBreak} from './editor/list-keyboard';export {planFormattedHeadingExit,executeFormattedHeadingExit,runFormattedHeadingExit} from './editor/heading-split';export {decisionConsumes} from './editor/edit-command';`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'QAEnter',write:false})).outputFiles[0].text+'\nglobalThis.qaEnter=QAEnter'
let browser,page
const report={checks:[],errors:[]}
try{
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version()
 page=await browser.newPage();page.on('pageerror',e=>report.errors.push(e.message))
 await page.setContent('<main id="pane" contenteditable="true"></main>');await page.addScriptTag({content:api})
 report.checks=await page.evaluate(()=>{
  const pane=document.querySelector('#pane'),s=getSelection(),a=window.qaEnter,rows=[]
  const info=d=>({kind:d.kind,consume:a.decisionConsumes(d),...(d.command?{command:d.command}:{})})
  const reset=html=>{pane.innerHTML=html;pane.focus()}
  const point=(id,off,end=off)=>{const n=pane.querySelector('#'+id).firstChild;s.setBaseAndExtent(n,off,n,end);return n}
  const identity=()=>[s.anchorNode,s.anchorOffset,s.focusNode,s.focusOffset]
  const same=(x,y)=>x.every((v,i)=>v===y[i])
  reset('<ul><li id="text">ALPHABRAVO</li><li id="after">Tail</li></ul>');let n=point('text',5),before=pane.innerHTML,sel=identity(),d=a.planSoftListBreak(s.getRangeAt(0))
  rows.push({id:'soft-plan',...info(d),pure:pane.innerHTML===before&&same(sel,identity())})
  let ok=d.kind==='mutation'&&a.executeSoftListBreak(d.plan),stable=pane.innerHTML
  rows.push({id:'soft-exact-once',ok,text:n.data,offset:s.anchorOffset,after:pane.querySelector('#after').textContent,twice:a.executeSoftListBreak(d.plan),stable:pane.innerHTML===stable})
  reset('<ul><li id="text">ALPHA<ul><li id="child">Child</li></ul></li></ul>');n=point('text',5);let child=pane.querySelector('#child');d=a.planSoftListBreak(s.getRangeAt(0));ok=d.kind==='mutation'&&a.executeSoftListBreak(d.plan)
  rows.push({id:'soft-tail-child',ok,text:n.data,offset:s.anchorOffset,childSame:pane.querySelector('#child')===child})
  reset('<ul><li id="text">ALPHA<wbr></li></ul>');n=point('text',5);s.setBaseAndExtent(n,5,n.parentElement,1);d=a.planSoftListBreak(s.getRangeAt(0));rows.push({id:'empty-visual-range',...info(d),rawCollapsed:s.isCollapsed,selected:s.toString()})
  reset('<ul><li id="text">ALPHABRAVO</li></ul>');point('text',5,2);before=pane.innerHTML;sel=identity();d=a.planSoftListBreak(s.getRangeAt(0));rows.push({id:'real-selected-range',...info(d),pure:pane.innerHTML===before&&same(sel,identity())})
  for(const html of ['<p id="text">ALPHA</p>','<ul><li><strong id="text">ALPHA</strong></li></ul>','<ul><li><pre><code id="text">ALPHA</code></pre></li></ul>','<ul><li><blockquote id="text">ALPHA</blockquote></li></ul>']){
    reset(html);point('text',2);rows.push({id:'native-soft-owner',...info(a.planSoftListBreak(s.getRangeAt(0)))})
  }
  reset('<ul><li id="text">ALPHA</li></ul>');n=point('text',2);d=a.planSoftListBreak(s.getRangeAt(0));s.collapse(n,1);stable=pane.innerHTML;rows.push({id:'stale-soft-range',ok:a.executeSoftListBreak(d.plan),stable:pane.innerHTML===stable})
  reset('<h2 data-id="anchor"><strong id="text">ALPHA</strong></h2><p id="after">Tail</p>');n=point('text',5);before=pane.innerHTML;sel=identity();d=a.planFormattedHeadingExit(pane,false)
  rows.push({id:'heading-plan',...info(d),pure:pane.innerHTML===before&&same(sel,identity())})
  ok=d.kind==='mutation'&&a.executeFormattedHeadingExit(d.plan);stable=pane.innerHTML;rows.push({id:'heading-exact-once',ok,idKept:pane.querySelector('h2').dataset.id,heading:pane.querySelector('h2').textContent,newP:pane.querySelector('h2').nextElementSibling?.textContent,tail:pane.querySelector('#after').textContent,offset:s.anchorOffset,twice:a.executeFormattedHeadingExit(d.plan),stable:pane.innerHTML===stable})
  reset('<h2 data-id="anchor"><strong id="text">ALPHA</strong></h2><p>Tail</p>');point('text',5);d=a.planFormattedHeadingExit(pane,false);pane.querySelector('h2').remove();stable=pane.innerHTML;rows.push({id:'stale-heading',ok:a.executeFormattedHeadingExit(d.plan),stable:pane.innerHTML===stable})
  reset('<h2><strong id="text">ALPHA</strong></h2><p>Tail</p>');point('text',5);d=a.planFormattedHeadingExit(pane,false);let prepared=0,committed=0
  ok=a.runFormattedHeadingExit(()=>a.executeFormattedHeadingExit(d.plan),()=>{prepared++;pane.querySelector('h2').after(document.createElement('hr'));stable=pane.innerHTML},()=>committed++)
  rows.push({id:'stale-heading-owner',ok,prepared,committed,stable:pane.innerHTML===stable})
  reset('<h2><strong id="text">ALPHA</strong></h2><p>Tail</p>');point('text',5);d=a.planFormattedHeadingExit(pane,false);prepared=0;committed=0
  ok=a.runFormattedHeadingExit(()=>a.executeFormattedHeadingExit(d.plan),()=>prepared++,()=>committed++)
  rows.push({id:'heading-owner-once',ok,prepared,committed,paragraphs:pane.querySelectorAll('p').length})
  for(const [html,off] of [['<h2 id="text">ALPHA</h2>',5],['<h2><strong id="text">ALPHA</strong></h2>',2],['<ul><li data-lmd-fold="open"><h2><strong id="text">ALPHA</strong></h2><ul><li>Child</li></ul></li></ul>',5],['<h2><span contenteditable="false"><strong id="text">ALPHA</strong></span></h2>',5]]){
   reset(html);point('text',off);rows.push({id:'native-heading-owner',...info(a.planFormattedHeadingExit(pane,false))})
  }
  reset('<h2><span class="vditor-ir__marker" data-type="heading-marker">## </span><span class="vditor-ir__node" data-type="strong"><span class="vditor-ir__marker">**</span><strong id="text">ALPHA</strong><span class="vditor-ir__marker">**</span></span><span id="suffix">BRAVO</span><span class="vditor-ir__marker" data-type="heading-id">{anchor}</span></h2><p>Tail</p>');point('text',5);const suffix=pane.querySelector('#suffix');before=pane.innerHTML;sel=identity();d=a.planFormattedHeadingExit(pane,true);const pure=pane.innerHTML===before&&same(sel,identity());ok=d.kind==='mutation'&&a.executeFormattedHeadingExit(d.plan)
  rows.push({id:'heading-ir-suffix',...info(d),pure,ok,heading:pane.querySelector('h2').textContent,newP:pane.querySelector('h2').nextElementSibling.textContent,suffixSame:pane.querySelector('#suffix')===suffix,offset:s.anchorOffset})
  // Use an explicit visible selection so switching IR marker visibility
  // cannot change which characters the test is asking to replace.
  for(const ir of [false,true])for(const backwards of [false,true]){
    const mk=ir?'<span class="vditor-ir__marker vditor-ir__marker--bi">**</span>':''
    const text='<strong id="marked">DEF</strong>',run=ir?'<span class="vditor-ir__node" data-type="strong">'+mk+text+mk+'</span>':text
    reset('<ul><li id="first">HEADER\nABC'+run+'GHI<ul><li id="kid">KEEP</li></ul></li><li>TAIL</li></ul>')
    const parent=pane.querySelector('#first'),start=parent.firstChild,end=pane.querySelector('#marked').firstChild,kid=pane.querySelector('#kid')
    if(backwards)s.setBaseAndExtent(end,3,start,9);else s.setBaseAndExtent(start,9,end,3)
    const copy=parent.innerHTML,command=a.planContinuationBreak(s.getRangeAt(0))
    const pure=parent.innerHTML===copy,ok=command?.()
    rows.push({id:'continuation-range-'+ir+'-'+backwards,pure,ok,body:parent.textContent,kid:parent.contains(kid),mark:!!parent.querySelector('strong'),caret:s.isCollapsed})
  }
  reset('<ul><li>HEADER\nAB<strong id="locked" contenteditable="false">CD</strong>EF</li></ul>')
  point('locked',1);rows.push({id:'continuation-readonly',ignored:!a.planContinuationBreak(s.getRangeAt(0))})
  return rows
 })
 const get=id=>report.checks.find(x=>x.id===id)
 assert.deepEqual(get('soft-plan'),{id:'soft-plan',kind:'mutation',consume:true,command:'list.softBreak',pure:true})
 assert.deepEqual(get('soft-exact-once'),{id:'soft-exact-once',ok:true,text:'ALPHA\nBRAVO',offset:6,after:'Tail',twice:false,stable:true})
 assert.deepEqual(get('soft-tail-child'),{id:'soft-tail-child',ok:true,text:'ALPHA\n\u200b',offset:6,childSame:true})
 assert.deepEqual(get('empty-visual-range'),{id:'empty-visual-range',kind:'mutation',consume:true,command:'list.softBreak',rawCollapsed:false,selected:''})
 assert.deepEqual(get('real-selected-range'),{id:'real-selected-range',kind:'delegateNative',consume:false,pure:true})
 for(const c of report.checks.filter(x=>x.id.startsWith('native-')))assert.deepEqual(c,{id:c.id,kind:'delegateNative',consume:false})
 for(const id of ['stale-soft-range','stale-heading'])assert.deepEqual(get(id),{id,ok:false,stable:true})
 assert.deepEqual(get('heading-plan'),{id:'heading-plan',kind:'mutation',consume:true,command:'paragraph.formattedHeadingExit',pure:true})
 assert.deepEqual(get('stale-heading-owner'),{id:'stale-heading-owner',ok:false,prepared:1,committed:0,stable:true})
 assert.deepEqual(get('heading-owner-once'),{id:'heading-owner-once',ok:true,prepared:1,committed:1,paragraphs:2})
 assert.deepEqual(get('heading-exact-once'),{id:'heading-exact-once',ok:true,idKept:'anchor',heading:'ALPHA',newP:'\u200b',tail:'Tail',offset:1,twice:false,stable:true})
 assert.deepEqual(get('heading-ir-suffix'),{id:'heading-ir-suffix',kind:'mutation',consume:true,command:'paragraph.formattedHeadingExit',pure:true,ok:true,heading:'## **ALPHA**{anchor}',newP:'\u200bBRAVO',suffixSame:true,offset:1})
 for(const row of report.checks.filter(c=>c.id.startsWith('continuation-range-')))assert.deepEqual(row,{id:row.id,pure:true,ok:true,body:'HEADER\nAB\nGHIKEEP',kid:true,mark:false,caret:true})
 assert.deepEqual(get('continuation-readonly'),{id:'continuation-readonly',ignored:true})
 assert.deepEqual(report.errors,[]);report.pass=true
}finally{
 await page?.close();await browser?.close();if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(report,null,2));console.log(JSON.stringify({pass:!!report.pass,checks:report.checks.length,errors:report.errors}))
}