// Isolated Chrome checks of the shared UI hint; never opens the live app.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {build} from 'esbuild'
import {chromium} from 'playwright'

const [{outputFiles},tokens,hints]=await Promise.all([
  build({entryPoints:['shared/uiHints.ts'],bundle:true,write:false,format:'iife',globalName:'Hints'}),
  readFile('web/tokens.css','utf8'),readFile('shared/uiHints.css','utf8')
])
const browser=await chromium.launch({channel:'chrome',headless:true})
try {
  const p=await browser.newPage({viewport:{width:390,height:480}})
  const errors=[];p.on('pageerror',e=>errors.push(String(e)))
  await p.setContent('<style>'+tokens+'\n'+hints+'</style><button id="icon" title="Settings"><svg></svg></button><button id="modal">open</button><dialog><span id="long" title="Long path with extra details" style="display:block;width:65px">Short</span></dialog><span class="vditor-reset"><a id="authored" title="Original metadata">Markdown</a></span><div title="Container path" style="position:absolute;bottom:30px"><button id="inherit" aria-label="Action" style="width:30px;height:30px"></button></div>')
  await p.addScriptTag({content:outputFiles[0].text})
  await p.evaluate(()=>{window.dispose=Hints.installUiHints();document.querySelector('#modal').onclick=()=>document.querySelector('dialog').showModal()})
  const icon=p.getByRole('button',{name:'Settings'}),tip=p.getByRole('tooltip')
  await icon.hover();await tip.waitFor();assert.equal(await tip.textContent(),'Settings')
  assert.equal(await icon.getAttribute('title'),'');await tip.hover();assert.ok(await tip.isVisible())
  await p.keyboard.press('Escape');await tip.waitFor({state:'hidden'});assert.equal(await icon.getAttribute('title'),'Settings')
  await p.keyboard.press('Tab');await tip.waitFor();assert.equal(await p.evaluate(()=>document.activeElement?.id),'icon')
  assert.equal(await tip.textContent(),'Settings');await p.keyboard.press('Escape');await tip.waitFor({state:'hidden'})
  await p.locator('#modal').click();await p.locator('#long').hover();await tip.waitFor()
  assert.ok(await tip.evaluate(el=>el.matches(':popover-open')&&!!el.closest('dialog[open]')))
  assert.equal(await p.locator('#long').getAttribute('aria-describedby'),'lmd-ui-hint')
  assert.ok(await tip.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=7&&r.right<=innerWidth-7&&r.top>=7&&r.bottom<=innerHeight-7}))
  const light=await tip.evaluate(el=>getComputedStyle(el).backgroundColor)
  await p.evaluate(()=>document.documentElement.dataset.theme='dark')
  assert.notEqual(await tip.evaluate(el=>getComputedStyle(el).backgroundColor),light)
  await p.evaluate(()=>{document.querySelector('#long').title='Updated path'})
  await p.waitForFunction(()=>document.querySelector('.lmd-ui-hint')?.textContent==='Updated path')
  assert.equal(await p.locator('#long').getAttribute('title'),'')
  await p.keyboard.press('Escape');await tip.waitFor({state:'hidden'})
  // Native Escape can close the dialog itself (a detached hover is over).
  await p.mouse.move(1,1);await p.waitForFunction(()=>document.querySelector('#long').title==='Updated path')
  await p.evaluate(()=>{document.querySelector('dialog').close();window.dispose();window.dispose=Hints.installUiHints(true)})
  await p.locator('#authored').hover();await p.waitForTimeout(400)
  assert.equal(await tip.count(),0);assert.equal(await p.locator('#authored').getAttribute('title'),'Original metadata')
  const inherited=p.locator('#inherit');await inherited.hover();await tip.waitFor();assert.equal(await tip.textContent(),'Action')
  assert.equal(await inherited.getAttribute('title'),'');assert.equal(await inherited.locator('..').getAttribute('title'),'Container path')
  await p.keyboard.press('Escape');await tip.waitFor({state:'hidden'});assert.equal(await inherited.getAttribute('title'),'')
  await p.mouse.move(380,470);await p.waitForFunction(()=>!document.querySelector('#inherit').hasAttribute('title'))
  await p.evaluate(()=>window.dispose());await p.close();assert.deepEqual(errors,[])
  console.log('PASS: pointer, keyboard, Escape, native-title restore, modal, viewport, theme, updated title and Markdown isolation')
} finally {await browser.close()}
