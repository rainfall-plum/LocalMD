// Native Chrome DOM fixture for the *pure* plan and one-shot execution
// contract. Programmatic selection is used ONLY here to prove node identity;
// rich-list-command.browser.mjs separately drives actual trusted user keys.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {chromium} from 'playwright'
import {build} from 'esbuild'
const bundle=(await build({entryPoints:['editor/list-keyboard.ts'],bundle:true,format:'iife',globalName:'QAList',write:false})).outputFiles[0].text+'\nglobalThis.qaList=QAList;'
let browser,page
const report={checks:[],errors:[]}
try{
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version()
 page=await browser.newPage();page.on('pageerror',e=>report.errors.push(e.message))
 await page.setContent('<pre id="pane" contenteditable="true"></pre>');await page.evaluate(bundle)
 const checks=await page.evaluate(()=>{
  const records=[],pane=document.querySelector('#pane'),s=getSelection(),api=qaList
  const reset=html=>{pane.innerHTML=html;pane.focus()}
  const text=id=>document.querySelector('#'+id).firstChild
  const select=(a,b=a,ao=1,bo=ao)=>s.setBaseAndExtent(text(a),ao,text(b),bo)
  const identity=()=>[s.anchorNode,s.anchorOffset,s.focusNode,s.focusOffset]
  const same=(a,b)=>a.every((x,i)=>x===b[i])
  const info=decision=>({kind:decision.kind,consume:api.decisionConsumes(decision),...('reason' in decision?{reason:decision.reason}:{}),...('command' in decision?{command:decision.command}:{})})
  reset('<ul data-marker="-"><li id="a">Parent</li><li id="b">Bravo<ol data-marker="."><li id="leaf">Leaf</li></ol></li><li id="c">Tail</li></ul>')
  select('b');const before=pane.innerHTML,position=identity(),leaf=document.querySelector('#leaf')
  let decision=api.planListSelection(s.getRangeAt(0),false)
  records.push({id:'pure-plan',...info(decision),htmlUnchanged:pane.innerHTML===before,selectionUnchanged:same(position,identity())})
  const executed=decision.kind==='mutation'&&api.executeListPlan(decision.plan)
  const after=pane.innerHTML,owner=document.querySelector('#b').parentElement?.parentElement
  records.push({id:'exactly-once',executed,owner:owner?.id,leafSame:document.querySelector('#leaf')===leaf,position:same(position,identity()),second:decision.kind==='mutation'&&api.executeListPlan(decision.plan),secondUnchanged:pane.innerHTML===after})
  reset('<ul><li id="a">Parent</li><li id="b">Bravo</li></ul>');select('a')
  let stable=pane.innerHTML;decision=api.planListSelection(s.getRangeAt(0),false)
  records.push({id:'first-item',...info(decision),unchanged:pane.innerHTML===stable})
  decision=api.planListSelection(s.getRangeAt(0),true)
  records.push({id:'top-level',...info(decision),unchanged:pane.innerHTML===stable})
  reset('<ul><li id="a">Parent</li><li id="b">Bravo</li></ul>');select('b')
  decision=api.planListSelection(s.getRangeAt(0),false);select('b','b',2,2);stable=pane.innerHTML
  records.push({id:'stale-selection',executed:decision.kind==='mutation'&&api.executeListPlan(decision.plan),unchanged:pane.innerHTML===stable})
  reset('<ul><li id="a">Parent</li><li id="b">Bravo</li><li id="c">Next</li></ul>');select('b')
  decision=api.planListSelection(s.getRangeAt(0),false);document.querySelector('#c').before(document.querySelector('#a'));stable=pane.innerHTML
  records.push({id:'stale-neighbor',executed:decision.kind==='mutation'&&api.executeListPlan(decision.plan),unchanged:pane.innerHTML===stable})
  reset('<ul><li id="a">Parent</li><li id="b">Bravo<ul><li id="c">Child</li></ul></li></ul>');select('b','c',1,1)
  decision=api.planListSelection(s.getRangeAt(0),false);records.push({id:'cross-list',...info(decision)})
  for(const markup of ['<pre><code id="b">Code</code></pre>','<table><tbody><tr><td id="b">Cell</td></tr></tbody></table>','<blockquote id="b">Quote</blockquote>']){
   reset('<ul><li id="a">Parent</li><li>'+markup+'</li></ul>');select('b')
   decision=api.planListSelection(s.getRangeAt(0),false);records.push({id:'specific-owner',...info(decision)})
  }
  reset('<blockquote><ul><li id="a">Parent</li><li id="b">Bravo</li></ul></blockquote>');select('b')
  records.push({id:'list-inside-quote',...info(api.planListSelection(s.getRangeAt(0),false))})
  reset('<ul><li id="a">Parent</li><li id="b">Bravo</li><li id="c">Charlie</li><li id="d">Tail</li></ul>');select('c','b',3,1)
  const reverse=identity();decision=api.planListSelection(s.getRangeAt(0),false)
  const moved=decision.kind==='mutation'&&api.executeListPlan(decision.plan)
  records.push({id:'reverse-multi',moved,position:same(reverse,identity()),bOwner:document.querySelector('#b').parentElement?.parentElement?.id,cOwner:document.querySelector('#c').parentElement?.parentElement?.id})
  return records
 })
 report.checks=checks
 const get=id=>checks.find(c=>c.id===id)
 assert.deepEqual(get('pure-plan'),{id:'pure-plan',kind:'mutation',consume:true,command:'list.indent',htmlUnchanged:true,selectionUnchanged:true})
 assert.deepEqual(get('exactly-once'),{id:'exactly-once',executed:true,owner:'a',leafSame:true,position:true,second:false,secondUnchanged:true})
 assert.deepEqual(get('first-item'),{id:'first-item',kind:'noOp',consume:true,reason:'no-preceding-item',unchanged:true})
 assert.deepEqual(get('top-level'),{id:'top-level',kind:'noOp',consume:true,reason:'no-parent-list',unchanged:true})
 for(const id of ['stale-selection','stale-neighbor'])assert.deepEqual(get(id),{id,executed:false,unchanged:true})
 assert.deepEqual(get('cross-list'),{id:'cross-list',kind:'unsupported',consume:false,reason:'different-list-parents'})
 for(const row of checks.filter(c=>c.id==='specific-owner'))assert.deepEqual(row,{id:'specific-owner',kind:'delegateNative',consume:false})
 assert.equal(get('list-inside-quote').kind,'mutation')
 assert.deepEqual(get('reverse-multi'),{id:'reverse-multi',moved:true,position:true,bOwner:'a',cOwner:'a'})
 assert.deepEqual(report.errors,[]);report.pass=true
}finally{
 await page?.close();await browser?.close()
 if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(report,null,2))
 console.log(JSON.stringify({pass:!!report.pass,checks:report.checks.length,errors:report.errors}))
}
