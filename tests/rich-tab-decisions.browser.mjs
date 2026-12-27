// Real Chromium DOM contract for the pure rich Tab planners. These are DOM
// fixture assertions, NOT trusted keyboard cases (rich-tab-owners does those).
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {build} from 'esbuild'
import {chromium} from 'playwright'
const bundle=(await build({stdin:{contents:[
  "export {decideRichCodeTab,applyRichCodeTab} from './editor/code-indent'",
  "export {decideTableTab,applyTableTab} from './editor/table-navigation'",
  "export {decisionConsumes} from './editor/edit-command'"
].join('\n'),resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'QACommands'})).outputFiles[0].text+'\nwindow.qa=QACommands;'
const report={checks:[],errors:[]};let browser,p
try{
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version()
 p=await browser.newPage()
 p.on('pageerror',e=>report.errors.push(e.message))
 await p.setContent('<div id="surface" contenteditable="true"><div data-type="code-block"><pre id="pre"><code>FIRST\nSECOND</code></pre></div><div data-type="code-block"><pre id="decorated"><code><span>Paint</span></code></pre></div><table id="t"><thead><tr><th align="left">A</th><th align="right">B</th></tr></thead><tbody><tr><td>C</td><td>D</td></tr></tbody></table><table id="head"><thead><tr><th>Only</th></tr></thead></table><p id="outside">Outside</p></div>')
 await p.evaluate(bundle)
 report.checks=await p.evaluate(()=>{
   const surface=document.querySelector('#surface'),pre=document.querySelector('#pre'),code=pre.firstElementChild,n=code.firstChild,sel=getSelection(),outside=document.querySelector('#outside').firstChild
   const t=document.querySelector('#t'),head=document.querySelector('#head'),cell=(r,c)=>t.rows[r].cells[c],checks=[]
   surface.focus()
   const key=(opt={})=>({shiftKey:false,ctrlKey:false,metaKey:false,altKey:false,isComposing:false,keyCode:9,...opt})
   const snapshot=()=>({html:surface.innerHTML,anchor:sel.anchorNode,a:sel.anchorOffset,focus:sel.focusNode,f:sel.focusOffset})
   const unchanged=before=>{const after=snapshot();return Object.keys(before).every(k=>after[k]===before[k])}
   const check=(name,pass)=>checks.push({name,pass:!!pass})
   const pure=(name,make,validate)=>{
     const before=snapshot(),d=make()
     check(name,unchanged(before)&&validate(d))
     return d
   }
   const collapse=node=>sel.collapse(node,0)
   collapse(n)
   pure('code no-op',()=>qa.decideRichCodeTab(pre,sel.getRangeAt(0),true),d=>d.kind==='noOp'&&qa.decisionConsumes(d))
   sel.setBaseAndExtent(n,n.length,n,0)
   const codePlan=pure('code backward selection pure',()=>qa.decideRichCodeTab(pre,sel.getRangeAt(0),false),d=>d.kind==='mutation'&&d.plan.backwards&&qa.decisionConsumes(d))
   qa.applyRichCodeTab(codePlan.plan)
   check('code execution retains reverse direction',code.textContent==='\tFIRST\n\tSECOND'&&sel.anchorOffset>sel.focusOffset)
   sel.setBaseAndExtent(code.firstChild,1,outside,2)
   pure('code cross-fence delegates',()=>qa.decideRichCodeTab(pre,sel.getRangeAt(0),false),d=>d.kind==='delegateNative'&&!qa.decisionConsumes(d))
   const decorated=document.querySelector('#decorated')
   collapse(decorated.querySelector('span').firstChild)
   pure('decorated code unsupported',()=>qa.decideRichCodeTab(decorated,sel.getRangeAt(0),false),d=>d.kind==='unsupported'&&!qa.decisionConsumes(d))
   collapse(cell(0,0).firstChild)
   pure('table first Shift+Tab',()=>qa.decideTableTab(cell(0,0),sel.getRangeAt(0),key({shiftKey:true})),d=>d.kind==='noOp'&&qa.decisionConsumes(d))
   const next=pure('table next pure',()=>qa.decideTableTab(cell(0,0),sel.getRangeAt(0),key()),d=>d.kind==='navigation'&&d.plan.cell===cell(0,1))
   const beforeNavigation=snapshot();check('navigation executor only returns cell',qa.applyTableTab(next.plan)===cell(0,1)&&unchanged(beforeNavigation))
   collapse(cell(0,1).firstChild)
   pure('header to body',()=>qa.decideTableTab(cell(0,1),sel.getRangeAt(0),key()),d=>d.kind==='navigation'&&d.plan.cell===cell(1,0))
   collapse(cell(1,0).firstChild)
   pure('body to header',()=>qa.decideTableTab(cell(1,0),sel.getRangeAt(0),key({shiftKey:true})),d=>d.kind==='navigation'&&d.plan.cell===cell(0,1))
   sel.setBaseAndExtent(cell(1,1).firstChild,0,outside,2)
   pure('table last cross-selection rejected',()=>qa.decideTableTab(cell(1,1),sel.getRangeAt(0),key()),d=>d.kind==='rejected'&&qa.decisionConsumes(d))
   collapse(cell(1,1).firstChild)
   pure('table last IME 229 rejected',()=>qa.decideTableTab(cell(1,1),sel.getRangeAt(0),key({keyCode:229})),d=>d.kind==='rejected'&&qa.decisionConsumes(d))
   pure('table last modified rejected',()=>qa.decideTableTab(cell(1,1),sel.getRangeAt(0),key({altKey:true})),d=>d.kind==='rejected'&&qa.decisionConsumes(d))
   const append=pure('table last row pure',()=>qa.decideTableTab(cell(1,1),sel.getRangeAt(0),key()),d=>d.kind==='mutation'&&d.plan.alignment.join(',')==='left,right'&&t.rows.length===2)
   const first=qa.applyTableTab(append.plan)
   check('table append executor preserves alignment',t.rows.length===3&&first===cell(2,0)&&[...t.rows[2].cells].every((c,i)=>c.textContent===' '&&c.getAttribute('align')===t.rows[0].cells[i].getAttribute('align')))
   collapse(head.rows[0].cells[0].firstChild)
   const only=pure('header-only append pure',()=>qa.decideTableTab(head.rows[0].cells[0],sel.getRangeAt(0),key()),d=>d.kind==='mutation'&&head.tBodies.length===0)
   const created=qa.applyTableTab(only.plan)
   check('header-only executor creates body',head.tBodies.length===1&&head.rows.length===2&&created===head.rows[1].cells[0]&&!created.hasAttribute('align'))
   return checks
 })
 assert.ok(report.checks.every(x=>x.pass),JSON.stringify(report.checks.filter(x=>!x.pass)))
 assert.deepEqual(report.errors,[])
}finally{
 await p?.close();await browser?.close()
 if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(report,null,2))
 console.log(JSON.stringify(report))
}
