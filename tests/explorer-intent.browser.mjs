// Isolated Chrome: real pointer/key/wheel events, no Windows window changes.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { build } from 'esbuild'
const browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
const script=(await build({entryPoints:['web/explorerReveal.ts'],bundle:true,format:'iife',globalName:'reveal',write:false})).outputFiles[0].text
try {
 const context=await browser.newContext({viewport:{width:800,height:600}}),p=await context.newPage()
 await p.setContent('<main style="height:200vh"><button style="position:fixed;left:200px;top:180px;width:30px;height:30px;overflow:hidden">Show</button><iframe style="position:fixed;left:231px;top:180px;width:160px;height:130px;border:0" srcdoc="<p>Editor</p>"></iframe><input style="position:fixed;left:400px;top:350px"></main>')
 await p.addScriptTag({content:script})
 await p.evaluate(()=>{document.querySelector('button').onclick=e=>{window.previous=window.intent;window.intent?.close();window.intent=reveal.watchRevealIntent(e)}})
 const btn=p.getByRole('button'),r=await btn.boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2
 const valid=()=>p.evaluate(()=>window.intent.current())
 let n=0
 async function check(name,action,want){await btn.click();assert.equal(await valid(),true,name+' initially');await action();if(!want)await p.waitForFunction(()=>!window.intent.current(),{},{timeout:800});assert.equal(await valid(),want,name);n++}
 await check('still',async()=>{},true)
 await check('6px hover drift',()=>p.mouse.move(x+6,y+4),true)
 await check('24px limit',()=>p.mouse.move(Math.floor(x)-23,Math.floor(y)),true)
 await check('28px displacement',()=>p.mouse.move(x-28,y),false)
 await check('cross into real iframe within 24px',()=>p.mouse.move(233,y),false)
 await check('new click at same coordinates',async()=>{await p.mouse.down();await p.mouse.up()},true) // a fresh genuine click re-arms the listener
 assert.equal(await p.evaluate(()=>window.previous.current()),false,'the previous intent was cancelled even at identical coordinates')
 await check('new click elsewhere',()=>p.locator('input').click(),false)
 await check('keyboard',()=>p.keyboard.press('a'),false)
 await check('wheel',()=>p.mouse.wheel(0,70),false)
 await check('key Tab',()=>p.keyboard.press('Tab'),false)
 await check('URL change',()=>p.evaluate(()=>location.hash='elsewhere'),false)
 await check('document hidden/page exit signal',()=>p.evaluate(()=>window.dispatchEvent(new Event('pagehide'))),false)
 await check('blur and return',()=>p.evaluate(()=>{window.dispatchEvent(new Event('blur'));window.dispatchEvent(new Event('focus'))}),false)
 await check('rendered document scroll',()=>p.evaluate(()=>window.dispatchEvent(new Event('scroll'))),false)
 await check('untrusted synthetic new action cannot arm',()=>p.evaluate(()=>document.querySelector('button').click()),false)
 await check('deadline',()=>p.waitForTimeout(5050),false)
 // Check a real browser-tab switch only when the browser reports an actual
 // focus/visibility transition. Headless shells can leave both tabs focused;
 // those runs explicitly remain unverified rather than counting a false pass.
 await btn.click();assert.equal(await valid(),true)
 await p.evaluate(()=>{window.switchObserved=false;window.addEventListener('blur',()=>{window.switchObserved=true},{once:true});document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible')window.switchObserved=true})})
 const other=await p.context().newPage();await other.setContent('<button>Other tab</button>');await other.bringToFront()
 await other.getByRole('button').click();await p.waitForTimeout(200)
 const observed=await p.evaluate(()=>window.switchObserved||!document.hasFocus()||document.visibilityState!=='visible')
 try{if(observed){assert.equal(await valid(),false,'actual tab focus/visibility change must invalidate confirmation');n++}else console.log('UNVERIFIED native tab switch: Headless Chromium reports both pages focused/visible; native Windows follow-up required.')}finally{await other.close()}
 console.log(n+' browser intent checks passed; temporary Chrome closes in finally')
} finally {await browser.close()}
