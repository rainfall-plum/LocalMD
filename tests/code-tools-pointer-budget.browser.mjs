// Isolated Chrome fixture exercising the production code-tools binding. Count
// hit-tests/geometry reads (not wall time) so CI load does not skew the result.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {chromium} from 'playwright'
const src=fileURLToPath(new URL('../editor/code-tools.ts',import.meta.url))
const {outputFiles}=await build({entryPoints:[src],bundle:true,write:false,format:'iife',globalName:'codeTools'})
const browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
const baseline=process.argv.includes('--baseline')
try{
 const page=await browser.newPage({viewport:{width:800,height:640}})
 await page.setContent(`<style>*{box-sizing:border-box}body{margin:0}#root{margin:16px}.vditor-preview{height:450px;overflow:auto}p,pre{margin:0}p{height:50px}code{display:block;height:100px;padding:28px 10px;background:#eee}i{display:block;height:36px}#lmd-code-tools{position:fixed}#spacer{height:800px}</style>
 <main id="root"><div class="vditor-content"><div class="vditor-preview"><p>Plain paragraph</p><pre><code data-localmd-language="text">first fence</code></pre><i></i><pre><code data-localmd-language="text">second fence</code></pre><div id="spacer"></div></div></div></main>`)
 await page.addScriptTag({content:outputFiles[0].text})
 await page.evaluate(()=>{
   const hit=document.elementFromPoint.bind(document),rect=Element.prototype.getBoundingClientRect
   window.probe={hit:0,codeRect:0}
   document.elementFromPoint=(x,y)=>{window.probe.hit++;return hit(x,y)}
   Element.prototype.getBoundingClientRect=function(){if(this.tagName==='CODE')window.probe.codeRect++;return rect.call(this)}
   window.tools=window.codeTools.bindCodeTools(document.querySelector('#root'))
 })
 const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
 const stats=()=>page.evaluate(()=>({...window.probe}))
 const delta=(a,b)=>Object.fromEntries(Object.keys(a).map(k=>[k,b[k]-a[k]]))
 const current=()=>page.locator('#lmd-code-tools').evaluate(el=>({hidden:el.hidden,top:parseFloat(el.style.top),left:parseFloat(el.style.left)}))
 const fenceTop=i=>page.locator('code').nth(i).evaluate(el=>el.getBoundingClientRect().top)
 const move=async(x,y)=>{await page.mouse.move(x,y);await settle()}
 async function steady(y){await move(22,y);const old=await stats();for(let i=0;i<12;i++)await move(30+5*i,y);return delta(old,await stats())}
 const plain=await steady(32);assert.ok((await current()).hidden)
 const fence=await steady(110);assert.equal((await current()).top,(await fenceTop(0))+8)
 await move(90,242);assert.equal((await current()).top,(await fenceTop(1))+8)
 // Short upward scroll keeps the same fence under the pointer. Scrolling its
 // header out of view hides the control, without waiting for another mousemove.
 await page.mouse.wheel(0,18);await page.waitForFunction(()=>document.querySelector('.vditor-preview').scrollTop>=18);await settle()
 assert.equal((await current()).top,(await fenceTop(1))+8)
 await page.mouse.wheel(0,350);await page.waitForFunction(()=>document.querySelector('.vditor-preview').scrollTop>280);await settle()
 assert.ok((await current()).hidden)
 await page.mouse.wheel(0,-500);await page.waitForFunction(()=>document.querySelector('.vditor-preview').scrollTop===0);await settle()
 assert.equal((await current()).top,(await fenceTop(1))+8)
 const left=(await current()).left
 await page.setViewportSize({width:620,height:640});await settle();assert.ok((await current()).left<left-100)
 // Editing/renderer notifications can invalidate the original fence surface
 // under a stationary pointer; the real binding exposes refresh() for these.
 await page.evaluate(()=>{const old=document.querySelectorAll('code')[1];old.className='language-mermaid';window.tools.refresh()});await settle()
 assert.ok((await current()).hidden)
 await page.evaluate(()=>{document.querySelectorAll('code')[1].className='language-bash';window.tools.refresh()});await settle()
 assert.equal((await current()).top,(await fenceTop(1))+8)
 await move(36,33);assert.ok((await current()).hidden)
 assert.equal(await page.locator('#lmd-code-tools').count(),1)
 console.log(JSON.stringify({browser:browser.version(),movesPerTarget:12,plain,fence,scrollResizeRerender:true,duplicateControls:0}))
 if(!baseline){assert.deepEqual(plain,{hit:0,codeRect:0});assert.deepEqual(fence,{hit:0,codeRect:0})}
}finally{await browser.close()}
