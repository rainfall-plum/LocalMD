// Full-workspace review. Temporary files and loopback only; production state is never used.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp, mkdir, rm, writeFile, readFile, utimes} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const project=process.cwd(),stage=process.env.LOCALMD_STAGED_ROOT,out=process.env.LOCALMD_AUDIT
const fixture=await mkdtemp(path.join(tmpdir(),'LocalMD-allui-'))
const folder=path.join(fixture,'notes')
await mkdir(folder)
const home=path.join(folder,'alpha.md'),alt=path.join(folder,'beta.md')
const lines='# Alpha\n\nHello.\n\n## Steps\n\nSecond paragraph.\n'
await writeFile(home,lines);await writeFile(alt,'# Beta\n\nSecond file\n');await utimes(home,new Date(),new Date(Date.now()+1500))
const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})})
const cfg=loadConfig('localmd.example.yaml')
cfg.server.port=port;cfg.roots=[{id:'notes',path:folder,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(fixture,'state'),imageDir:path.join(fixture,'images')})
if(stage)process.chdir(stage)
const service=await createServer(cfg)
let browser
try{
 await service.app.listen({port,host:'127.0.0.1'});browser=await chromium.launch({channel:'chrome',headless:true})
 const ctx=await browser.newContext({viewport:{width:1280,height:800},colorScheme:'light'}), errors=[],external=[]
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
 const page=await ctx.newPage();page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(String(e)))
 const shot=async(name)=>{if(out){await mkdir(out,{recursive:true});await page.screenshot({path:path.join(out,name+'.png'),animations:'disabled'})}}
 const wait=async()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
 await page.goto(service.ticket())
 await page.locator('iframe').contentFrame().locator('h1').filter({hasText:'Alpha'}).waitFor()
// Deliberately hold only the test lease so DOM selection and completed navigation can be distinguished.
await page.setViewportSize({width:320,height:550});const focusLog=[]
await page.evaluate(()=>{window.focusAudit=[];for(const k of ['focusin','focusout'])document.addEventListener(k,e=>window.focusAudit.push([Math.round(performance.now()),k,e.target.tagName,e.target.className||'']),true)})
const evidence=async(label)=>{const state=await page.evaluate(()=>({name:document.querySelector('.breadcrumb [aria-current=page]')?.textContent,focus:document.activeElement?.tagName+' '+document.activeElement?.className,drawer:!!document.querySelector('.shade'),focusExpand:document.activeElement===document.querySelector('.expand'),events:window.focusAudit.slice(-8)}));focusLog.push([label,state]);return state}
let release;const gate=new Promise(r=>release=r);await page.route('**/api/docs/*/lease',async r=>{if(r.request().method()==='POST')await gate;return r.continue().catch(()=>{})})
await page.locator('.expand').waitFor();await page.locator('.expand').click();const search=page.getByRole('combobox');await search.fill('beta');await search.press('Enter');await page.locator('.breadcrumb [aria-current=page]').filter({hasText:'beta.md'}).waitFor();await wait();await evidence('selected, lease pending');release()
await page.waitForFunction(()=>document.querySelector('.expand')===document.activeElement,{},{timeout:5000});await evidence('lease granted');await page.unroute('**/api/docs/*/lease')
for(let i=0;i<8;i++){const target=i%2?'beta.md':'alpha.md';await page.locator('.expand').click();await page.locator('.recent-items .file-row').filter({hasText:target}).click();await page.locator('.breadcrumb [aria-current=page]').filter({hasText:target}).waitFor();await wait();await evidence('immediate '+i)
 await page.waitForFunction(()=>document.querySelector('.expand')===document.activeElement,{},{timeout:5000});await evidence('settled '+i)}
const dir=path.join(project,'docs','controls-audit');await writeFile(path.join(dir,'mobile-focus.json'),JSON.stringify(focusLog,null,2));console.log(focusLog.map(([k,v])=>[k,v.name,v.focus,v.drawer]));assert.deepEqual(errors,[])
}finally{process.chdir(project);await browser?.close();await service.close();const p=path.resolve(fixture),t=path.resolve(tmpdir());if(path.dirname(p)===t&&path.basename(p).startsWith('LocalMD-allui-'))await rm(p,{recursive:true,force:true,maxRetries:3})}
