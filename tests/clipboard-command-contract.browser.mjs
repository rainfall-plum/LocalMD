// Contract checks for detached command planning in a real browser DOM.
// The serializer/parser used below is deliberately synthetic; the existing
// product browser tests exercise the same commands against actual Vditor/Lute.
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {writeFile} from 'node:fs/promises'
const source=`
import {planMergeBeforeSoftLines,executeParagraphJoin} from './editor/paragraph-break.ts'
import {planCodeClipboardHazard,planRichCodePaste,planImmediateCodePaste} from './editor/code-paste.ts'
import {planMarkdownListPaste} from './editor/list-paste.ts'
import {planMarkdownParagraphPaste} from './editor/block-paste.ts'
import {executeClipboardMutation} from './editor/clipboard-command.ts'
window.qaDecisions={planMergeBeforeSoftLines,executeParagraphJoin,planCodeClipboardHazard,planRichCodePaste,planImmediateCodePaste,planMarkdownListPaste,planMarkdownParagraphPaste,executeClipboardMutation}
`
const bundle=await build({stdin:{contents:source,resolveDir:process.cwd()},bundle:true,write:false,platform:'browser',format:'iife'})
let browser,context
const result={cases:[],errors:[],external:[]}
try{
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});result.chrome=browser.version()
 context=await browser.newContext()
 await context.route('**/*',route=>{result.external.push(route.request().url());return route.abort()})
 const page=await context.newPage();page.on('pageerror',e=>result.errors.push(e.message));await page.setContent('<main></main>');await page.addScriptTag({content:bundle.outputFiles[0].text})
 result.cases=await page.evaluate(()=>{
   const q=window.qaDecisions, results=[]
   const check=(x,msg)=>{if(!x)throw Error(msg)}
   function test(name,fn){try{fn();results.push({name,pass:true})}catch(e){results.push({name,pass:false,error:String(e.message)})}}
   const make=html=>{document.querySelector('main').innerHTML='<pre id="editor" contenteditable="true">'+html+'</pre>';const pane=document.querySelector('pre');pane.focus();return pane}
   const select=(a,start,b=a,end=start)=>getSelection().setBaseAndExtent(a,start,b,end)
   const serializer=html=>{const t=document.createElement('template');t.innerHTML=html;return [...t.content.children].map(n=>n.textContent).join('\n\n')+'\n'}
   // Any attempted actual parse in this simple code shape is unexpected.
   const codec={VditorDOM2Md(){throw Error('unnecessary code witness')},Md2VditorDOM(){throw Error('unnecessary code witness')}}
   const list=()=>'<ul data-block="0"><li data-marker="-">One</li><li data-marker="-">Two</li></ul>'
   test('paragraph-plan-local-execute-once',()=>{
     const pane=make('<p data-block="0">A</p><p data-block="0">B\nC</p>'),a=pane.firstElementChild.firstChild
     select(a,1);const before=pane.innerHTML;let marks=0;let calls=0
     const d=q.planMergeBeforeSoftLines(pane,false,html=>{calls++;return serializer(html)})
     check(d.kind==='mutation'&&d.owner==='paragraph','join decision');check(calls===3,'only detached two-block witness')
     check(pane.innerHTML===before&&getSelection().anchorNode===a&&marks===0,'planning mutated live DOM/selection')
     check(q.executeParagraphJoin(d.plan,()=>marks++),'execution')
     check(pane.children.length===1&&pane.textContent==='A\nB\nC'&&marks===1,'local merge')
     check(!q.executeParagraphJoin(d.plan,()=>marks++)&&marks===1,'duplicate execution')
   })
   test('paragraph-stale-unsupported-native',()=>{
     const pane=make('<p data-block="0">AB</p><p data-block="0">B\nC</p>'),a=pane.firstElementChild.firstChild
     const before=pane.innerHTML;select(a,1);let calls=0
     check(q.planMergeBeforeSoftLines(pane,false,()=>{calls++;return ''}).kind==='delegateNative'&&calls===0,'ordinary deletion does not serialize')
     select(a,2);const unsupported=q.planMergeBeforeSoftLines(pane,false,()=> 'different')
     check(unsupported.kind==='unsupported'&&!unsupported.consume&&pane.innerHTML===before,'serializer witness rejection')
     const d=q.planMergeBeforeSoftLines(pane,false,serializer);check(d.kind==='mutation','seam plan')
     select(a,1);let marks=0;check(!q.executeParagraphJoin(d.plan,()=>marks++)&&marks===0&&pane.innerHTML===before,'stale join mutation')
   })
   test('WYS-code-parent-clipboard-once',()=>{
     const pane=make('<p data-block="0"><code data-marker="&#96;">abc</code></p>'),code=pane.querySelector('code'),n=code.firstChild
     select(n,1,n,2);let inputs=0;pane.addEventListener('input',()=>inputs++);const before=pane.innerHTML
     const d=q.planRichCodePaste(pane,'XY',codec)
     check(d.kind==='mutation'&&d.owner==='code','code plan')
     check(pane.innerHTML===before&&inputs===0&&getSelection().toString()==='b','planner changed code')
     check(q.executeClipboardMutation(d.plan).kind==='completed'&&code.textContent==='aXYc'&&inputs===1&&getSelection().anchorOffset===3,'code execute')
     check(q.executeClipboardMutation(d.plan).kind==='stale'&&inputs===1,'duplicate execution')
   })
   test('IR-code-literal-selection',()=>{
     const pane=make('<p data-block="0"><span data-type="code"><span>`</span><code>abc</code><span>`</span></span></p>'),code=pane.querySelector('code'),n=code.firstChild
     select(n,1,n,2);const before=pane.innerHTML
     const d=q.planImmediateCodePaste(pane,'X\nY')
     check(d.kind==='mutation'&&pane.innerHTML===before,'IR plan mutated')
     check(q.executeClipboardMutation(d.plan).kind==='completed'&&code.textContent==='aX Yc','IR code edit')
   })
   test('clipboard-stale-range-rejected',()=>{
     const pane=make('<p data-block="0"><code data-marker="&#96;">abc</code></p>'),n=pane.querySelector('code').firstChild
     select(n,1,n,2);const d=q.planRichCodePaste(pane,'XY',codec),before=pane.innerHTML
     check(d.kind==='mutation','plan');select(n,0)
     check(q.executeClipboardMutation(d.plan).kind==='stale'&&pane.innerHTML===before,'stale range edited')
   })
   test('hazard-rejection-and-native-delegation',()=>{
     const pane=make('<table data-block="0"><tbody><tr><td>ABC</td><td>Peer</td></tr></tbody></table>'),n=pane.querySelector('td').firstChild
     select(n,1);const before=pane.innerHTML
     const d=q.planCodeClipboardHazard(pane,'ir','A|B');check(d.kind==='delegateNative','simple single-cell pipe is now safely escaped by the rich serializer')
     const complex=q.planCodeClipboardHazard(pane,'ir','A|B\nZ');check(complex.kind==='rejected'&&complex.consume&&complex.reason==='cell-pipe','multiline hazard not rejected')
     const slash=q.planCodeClipboardHazard(pane,'ir','A|B\\Z');check(slash.kind==='rejected'&&slash.consume&&slash.reason==='cell-pipe','complex escape hazard not rejected')
     select(n,1,pane.querySelectorAll('td')[1].firstChild,1)
     const cross=q.planCodeClipboardHazard(pane,'ir','A|B');check(cross.kind==='rejected'&&cross.consume&&cross.reason==='cell-pipe','cross-cell hazard not rejected')
     select(n,1)
     check(pane.innerHTML===before&&q.planRichCodePaste(pane,'Text',codec).kind==='delegateNative','native fallback altered')
   })
   test('list-plan-preserves-sides-execute-once',()=>{
     const pane=make('<p data-block="0">AB</p>'),n=pane.firstElementChild.firstChild
     select(n,1);const before=pane.innerHTML
     const d=q.planMarkdownListPaste(pane,'- One\n- Two',list)
     check(d.kind==='mutation'&&d.owner==='list'&&pane.innerHTML===before,'list plan mutated')
     const x=q.executeClipboardMutation(d.plan)
     check(x.kind==='completed'&&x.value.length===1&&pane.children.length===3&&pane.textContent==='AOneTwoB','list sides')
     check(q.executeClipboardMutation(d.plan).kind==='stale','duplicate list edit')
   })
   test('list-protect-task-owned-subtree',()=>{
     const pane=make('<ul data-block="0"><li class="vditor-task"><input type="checkbox"> Parent<ul><li>Child</li></ul></li></ul>'),n=pane.querySelector('li').childNodes[1]
     select(n,3);const before=pane.innerHTML
     const d=q.planMarkdownListPaste(pane,'- One\n- Two',list)
     check(d.kind==='rejected'&&d.consume&&pane.innerHTML===before,'hidden task body damaged')
   })
   test('paragraph-candidate-refused-without-edit',()=>{
     const pane=make('<p data-block="0">ABC</p>'),n=pane.firstElementChild.firstChild
     select(n,1,n,2);let calls=0;const before=pane.innerHTML
     const d=q.planMarkdownParagraphPaste(pane,'One\nTwo',undefined,false,(md,p,s)=>{calls++;check(md==='AOne\nTwoC'&&p===pane.firstElementChild&&s==='C','partial candidate');return false})
     check(d.kind==='mutation'&&calls===0&&pane.innerHTML===before,'early adapter execution')
     const x=q.executeClipboardMutation(d.plan)
     check(x.kind==='completed'&&!x.value&&calls===1&&pane.innerHTML===before,'adapter decline not clean')
   })
   return results
 })
 await page.close()
}finally{
 result.pages=context?.pages().length;await context?.close();await browser?.close()
 if(process.env.QA_EVIDENCE)await writeFile(process.env.QA_EVIDENCE,JSON.stringify(result,null,2))
}
console.log(JSON.stringify(result));assert.ok(result.cases.every(c=>c.pass));assert.deepEqual(result.errors,[]);assert.deepEqual(result.external,[])
