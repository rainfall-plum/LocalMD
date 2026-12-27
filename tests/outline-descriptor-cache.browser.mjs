// Real DOM/MutationObserver negative controls. This test-only module bundle
// does not replace or instrument the product build; the real application
// owner is independently covered by s6-outline-projection-cache.browser.mjs.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {build} from 'esbuild'
import {chromium} from 'playwright'
const out=process.env.QA_EVIDENCE
if(out!==undefined){assert(out,'QA_EVIDENCE must not be empty');await(await fs.open(out,'wx')).close()}
const result={chrome:null,rows:[],passed:0,errors:[],external:[],cleanup:{closed:false}}
const bundle=await build({stdin:{contents:"export {OutlineDescriptorCache} from './editor/outline-descriptor-cache';export {documentHeadings,headingTitle,explicitHeadingId} from './editor/document-anchors'",resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'OutlineQA',platform:'browser'})
let browser,ctx,page
try{
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']})
 result.chrome=browser.version();ctx=await browser.newContext({serviceWorkers:'block'});await ctx.route('**/*',route=>{const u=new URL(route.request().url());if(u.protocol==='http:'||u.protocol==='https:'){result.external.push(u.origin);return route.abort('blockedbyclient')}return route.continue()})
 page=await ctx.newPage();page.on('pageerror',e=>result.errors.push(e.message));await page.setContent('<main id="root"><pre class="vditor-reset" id="pane"></pre></main>')
 await page.addScriptTag({content:bundle.outputFiles[0].text})
 const report=await page.evaluate(async()=>{
  const {OutlineDescriptorCache,documentHeadings,headingTitle,explicitHeadingId}=window.OutlineQA
  const root=document.querySelector('#root');let pane=document.querySelector('#pane')
  const setup=()=>{pane.innerHTML='<h2 id="a">Alpha <span id="format" class="vditor-ir__marker">***</span></h2><p id="p">Plain body</p><h3 id="b" data-id="explicit">Beta <span id="idmarker" class="vditor-ir__marker" data-type="heading-id">{source-id}</span></h3><h4 id="c">Gamma</h4><ul><li><h5 id="nested">Nested</h5><p id="nestedbody">list body</p></li></ul>'}
  setup()
  for(let i=0;i<17;i++){const h=document.createElement('h2');h.id='extra'+i;h.textContent='Stable extra '+i;pane.append(h)}
  const cache=new OutlineDescriptorCache(root),observer=new MutationObserver(records=>cache.invalidate(records))
  observer.observe(root,{childList:true,characterData:true,subtree:true})
  let scope={document:{},epoch:1,revision:0,dialect:'wys-v1',authority:'owner-one',eligible:true}
  const rows=[],describe=h=>[Number(h.tagName[1]),headingTitle(h),explicitHeadingId(h)]
  const read=(label,expected)=>{
   const pending=observer.takeRecords();if(pending.length)cache.invalidate(pending)
   const heads=documentHeadings(pane),misses=[]
   const actual=cache.resolve(pane,heads,scope,h=>{misses.push(h.id||h.textContent.slice(0,10));return describe(h)})
   const oracle=documentHeadings(pane).map(describe)
   const pass=JSON.stringify(actual)===JSON.stringify(oracle)&&misses.length===expected
   rows.push({label,actual:misses.length,expected,misses:misses.slice(0,10),same:JSON.stringify(actual)===JSON.stringify(oracle),pass})
   if(!pass)throw Error(label+': misses '+misses.length+' expected '+expected+' or different descriptor')
   return actual
  }
  const rev=()=>{scope={...scope,revision:scope.revision+1}}
  try{
   read('cold direct H20+nested H1',21)
   read('warm same scope always recomputes nested',1)
   const largeP=pane.querySelector('#p')
   largeP.firstChild.data='x'.repeat(128*1024);rev();read('large ordinary paragraph, no heading changed',1)
   const many=document.createDocumentFragment();for(let i=0;i<4097;i++){const span=document.createElement('span');span.textContent='x';many.append(span)}
   largeP.append(many);rev();read('single large childList exceeds combined node budget: cold',21)
   read('warm after large insertion fallback',1)
   pane.querySelector('#p').firstChild.data+='x';rev();read('native DOM body mutation, next source revision',1)
   pane.querySelector('#a').firstChild.data+='x';rev();read('same-task top heading text mutation, root takeRecords',2)
   pane.querySelector('#format').className='visible';rev();read('same-task marker class attribute, internal takeRecords',2)
   pane.querySelector('#b').setAttribute('data-id','changed-id');rev();read('same-task explicit root attribute',2)
   pane.querySelector('#b').removeAttribute('data-id');rev();read('remove explicit id, recover exact IR source marker',2)
   pane.querySelector('#idmarker').setAttribute('data-type','other');rev();read('marker type attr changes explicit id',2)
   pane.querySelector('#idmarker').setAttribute('data-type','heading-id');await Promise.resolve();rev();read('delivered attribute mutation',2)
   pane.querySelector('#nestedbody').firstChild.data+='x';rev();read('nested body mutation keeps nested on original path',1)
   const c=pane.querySelector('#c');pane.insertBefore(c,pane.firstChild);rev();read('move direct heading invalidates moved identity/order',2)
   const a=pane.querySelector('#a'),replacement=a.cloneNode(true);replacement.firstChild.data='Replacement'
   a.className='old disconnected IR title';a.replaceWith(replacement);rev()
   read('replace direct H after its old class mutation: root retirement proves stale attrs harmless',2)
   const a2=pane.querySelector('#a'),replacement2=a2.cloneNode(true);replacement2.firstChild.data='Replacement again'
   a2.className='another retired IR title';a2.replaceWith(replacement2);await Promise.resolve();rev()
   read('delivered root retirement and later detached attribute record cannot clear unrelated H',2)
   const b=pane.querySelector('#b');b.remove();rev();read('remove direct heading',1)
   pane.append(b);rev();read('re-add prior identity after removal',2)
   const unknown=document.createTextNode('detached unknown')
   cache.invalidate([{type:'characterData',target:unknown}]);rev();read('synthetic unproven detached record: fail back completely',21)
   const unproven=document.createElement('h2')
   cache.invalidate([{type:'attributes',attributeName:'class',target:unproven}]);rev();read('synthetic detached heading without observed retirement: fail back completely',21)
   scope={...scope,revision:scope.revision+2};read('noncontiguous source revision: cold',21)
   scope={...scope,revision:0};read('source revision rollback: cold',21)
   scope={...scope,authority:'owner-two'};read('host authority changed: cold',21)
   scope={...scope,dialect:'ir-v1'};read('mode/parser dialect changed: cold',21)
   scope={...scope,epoch:scope.epoch+1};read('projection epoch changed: cold',21)
   scope={...scope,document:{}};read('document identity changed: cold',21)
   scope={...scope,eligible:false};read('composing/loading/blocked/reading fallback',21)
   scope={...scope,eligible:true};read('authority re-enters eligible cache: cold',21)
   pane.classList.add('vditor-test-change');rev();read('pane attr is unproven scope: cold',21)
   const replacementPane=pane.cloneNode(true);pane.replaceWith(replacementPane);pane=replacementPane;rev();read('new pane fallback',21)
   cache.reset();read('reset before mount/page lifecycle',21)
   const setHeads=n=>{pane.replaceChildren(...Array.from({length:n},(_,i)=>{const h=document.createElement('h2');h.textContent='Threshold '+i;return h}));rev()}
   const attrs=expected=>{if(!!cache.attributes!==expected)throw Error('unexpected extra attribute observer at heading threshold')}
   setHeads(0);read('zero headings no extra observer',0);attrs(false)
   setHeads(1);read('one heading no cache',1);read('one heading still full',1);attrs(false)
   setHeads(15);read('fifteen direct below threshold',15);read('below threshold still full',15);attrs(false)
   setHeads(16);read('sixteen direct first eligible cold',16);read('sixteen direct warm',0);attrs(true)
   const last=pane.lastElementChild;last.remove();rev();read('cross below threshold clears and disconnects',15);attrs(false)
   pane.append(last);rev();read('cross above threshold rebuild cold',16);read('cross above warm',0);attrs(true)
   const quote=document.createElement('blockquote');for(let i=0;i<16;i++){const h=document.createElement('h2');h.textContent='Nested '+i;quote.append(h)}
   pane.replaceChildren(quote);rev();read('pure nested large outline never starts attrs observer',16);attrs(false)
   pane.replaceChildren(...Array.from({length:1025},(_,i)=>{const h=document.createElement('h2');h.textContent='Limit '+i;return h}));rev();read('heading count above capacity fallback',1025);read('no retained entries over count capacity',1025)
   setHeads(15);const huge=document.createElement('h2');huge.id='huge';huge.textContent='x'.repeat(256*1024+1);pane.append(huge);rev()
   read('descriptor text above retention budget',16);attrs(false);read('no retained tuple over text capacity',16);attrs(false)
   return {rows,pass:true}
  }finally{observer.disconnect();cache.reset()}
 })
 result.rows=report.rows;result.passed=report.rows.filter(r=>r.pass).length
 assert(report.pass);assert.equal(report.rows.length,46);assert.equal(result.passed,46)
 assert.deepEqual(result.external,[]);assert.deepEqual(result.errors,[])
}catch(error){result.failure=String(error.stack||error);throw error}
finally{
 try{
  try{await page?.close()}finally{try{result.cleanup.pages=ctx?.pages().length??0;await ctx?.close()}finally{await browser?.close()}}
  result.cleanup.closed=true
 }finally{if(out!==undefined)await fs.writeFile(out,JSON.stringify(result,null,2))}
}
console.log(JSON.stringify(result))
