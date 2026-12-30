// Native Chrome, production iframe and isolated in-memory document. Pass
// --served after restart to test actual bytes served by the local installation.
// LOCALMD_SHOT_DIR optionally saves unedited browser screenshots outside source.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile,mkdir} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {chromium} from 'playwright'
const digest=x=>createHash('sha256').update(x).digest('hex')
// Frozen from the approved LocalMD prototype, not the implementation: ordered
// SVG path data and paint kind, so identical first strokes can't mask swaps.
const art={
  "bold": "66ef7c7fef1b1ec36c2a",
  "italic": "ca3cb5fbda7aa52aeb27",
  "strike": "e10cd90120c909d5c923",
  "link": "54e9522f64eaf23d514f",
  "inline-code": "95e9bb3a79850aa4654e",
  "clear": "67e8b82b8e3240c14ba3",
  "fold": "1e454028a4f042dcf2d9",
  "ordered": "353de7095b824644956d",
  "bullet": "2927b26385f1f303f771",
  "copy": "2774dc3759fd79ddc92a",
  "paragraph": "7c4d3c9b7818347c389d",
  "h1": "92d39b7251598b0f2d2f",
  "h2": "0bcd1bee0fc527e00a77",
  "h3": "cb000364c3cb976792ab",
  "h4": "1387eccfabc7d1d78f85",
  "h5": "93bd9156018b602069b5",
  "h6": "80e211c8f70550ffca3f",
  "quote": "24daccb2e3f00a4afbbd",
  "fence": "95e9bb3a79850aa4654e",
  "task": "9c8ee4fc92c4e9cc43d1",
  "chevron": "4b7af602ddaa5776f4cd",
  "check": "bb0f457f51dc5a8961fb"
}
const actionIds=['bold','italic','strike','link','inline-code','clear','fold','ordered','bullet','copy']
const commands={bold:'bold',italic:'italic',strike:'strike',link:'link','inline-code':'inline-code',list:'bullet','ordered-list':'ordered',check:'task','lmd-fold':'fold',quote:'quote'}
const types=['paragraph','h1','h2','heading','h4','h5','h6','bullet','ordered','quote','fence','fold'] // production commands, not the demo
const served=process.argv.includes('--served'),fast=process.argv.includes('--fast')
const origin='http://127.0.0.1:17680'
const payload=served?await (async()=>{const r=await fetch(origin+'/editor.html');assert.equal(r.status,200);return Buffer.from(await r.arrayBuffer())})():await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'))
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const shotDir=process.env.LOCALMD_SHOT_DIR
if(shotDir)await mkdir(shotDir,{recursive:true})
console.log('Editor SHA-256',digest(payload),served?'(served)':'(candidate)')
// Use normal mouse/key input. The harness only supplies the real editor's
// documented host lifecycle. DOM inspection is read-only, never simulated UI.
async function check(theme,viewport,coarse=false){
 const page=await browser.newPage({viewport,deviceScaleFactor:1,hasTouch:coarse})
 const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(5500)
 try{
  await page.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>LocalMD 图标验收</title><style>body{margin:0}iframe{display:block;width:100vw;height:100vh;border:0}</style></html>'}):r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:payload}):r.abort())
  await page.goto(origin+'/')
  const md='# Bash 脚本笔记\n\n用 **printf** 输出带换行的文本。\n\n- 先检查输入参数\n- 再运行命令并记录输出\n\n> 遇到错误时，先检查执行环境。\n\n## 检查执行结果\n\n先查看退出状态，再决定是否重试。'
  await page.evaluate(({md,theme})=>{
   const frame=document.createElement('iframe');frame.src='/editor.html';frame.setAttribute('sandbox','allow-scripts')
   const {port1,port2}=new MessageChannel();window.fixture={events:[],value:md}
   port1.onmessage=({data})=>{window.fixture.events.push(data.type);if(data.type==='change')window.fixture.value=data.value
    if(data.type==='hello'){port1.postMessage({type:'appearance',theme,toolbar:'full'});port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,value:md,history:{domain:'qa-visual',seq:1,editable:true,requestFloor:0}})} }
   frame.onload=()=>frame.contentWindow.postMessage({type:'connect',challenge:'visual'},'*',[port2]);document.body.append(frame)
  },{md,theme})
  await page.waitForFunction(()=>window.fixture.events.includes('ready'))
  const f=page.frameLocator('iframe');const main=f.locator('.vditor-toolbar');const pane=f.locator('.vditor-wysiwyg > .vditor-reset:visible')
  const palette=f.getByRole('toolbar',{name:'选区编辑工具栏'}),menu=f.getByRole('menu',{name:'转换选中内容'}),trigger=palette.locator('.lmd-selection-type-button')
  const shot=async name=>{if(shotDir)await page.screenshot({path:join(shotDir,name+'.png')})}
  async function icon(svg,id){
   // Check actual computed paint (including Vditor's inherited defaults), not
   // just equality between two places that might both render incorrectly.
   const q=await svg.evaluate(s=>({box:s.getAttribute('viewBox'),hidden:s.getAttribute('aria-hidden'),cap:getComputedStyle(s).strokeLinecap,join:getComputedStyle(s).strokeLinejoin,
    size:s.getBoundingClientRect().width,paths:[...s.querySelectorAll('path')].map(p=>{const z=getComputedStyle(p);return [p.getAttribute('d'),z.fill==='none'&&z.stroke!=='none'?'line':z.fill!=='none'&&z.stroke==='none'?'solid':'invalid']})}))
   assert.equal(q.box,'0 0 24 24',id);assert.equal(q.hidden,'true',id);assert.equal(q.cap,'round',id);assert.equal(q.join,'round',id)
   assert.equal(digest(JSON.stringify(q.paths)).slice(0,20),art[id],id+' actual SVG shapes/paint differ from approved paths')
   return q
  }
  async function shortSelect(){const r=await pane.locator('strong').evaluate(s=>{const r=document.createRange();r.selectNodeContents(s);const b=r.getBoundingClientRect();return {x:b.left+1,y:b.top+b.height/2,end:b.right-1}});await page.mouse.move(r.x,r.y);await page.mouse.down();await page.mouse.move(r.end,r.y,{steps:8});await page.mouse.up();await palette.waitFor();assert.equal(await palette.locator('[data-format="bold"]').getAttribute('aria-pressed'),'true')}
  const expand=main.locator('.lmd-more-tools');const strike=main.locator('[data-type="strike"]');if(!(await strike.isVisible()))await expand.click()
  for(const [command,id] of Object.entries(commands)){const svg=main.locator('[data-type="'+command+'"] > svg').first();await svg.waitFor();const r=await icon(svg,id);assert.equal(r.size,14,'top '+id+' size')}
  await expand.click();assert.ok(!(await strike.isVisible()),'compact hides existing secondary commands');await expand.click();assert.ok(await strike.isVisible());
  await shortSelect()
  const buttons=palette.locator('.lmd-selection-actions button');assert.equal(await buttons.count(),10)
  const geom=await buttons.evaluateAll(bs=>bs.map(b=>{const r=b.getBoundingClientRect();return [r.left,r.top,r.width,r.height]}));assert.equal(new Set(geom.slice(0,5).map(r=>r[1])).size,1);assert.equal(new Set(geom.slice(5).map(r=>r[1])).size,1);assert.ok(geom[5][1]>geom[0][1]);
  for(let i=0;i<10;i++){const r=await icon(buttons.nth(i).locator('svg'),actionIds[i]);assert.equal(r.size,16.5);assert.equal(geom[i][0],geom[i%5][0]);if(i<5&&i>0)assert.ok(geom[i][0]>=geom[i-1][0]+geom[i-1][2]);assert.equal(geom[i][2],coarse?44:31);assert.equal(geom[i][3],coarse?44:29)}
  assert.equal((await icon(trigger.locator('svg').first(),'paragraph')).size,16.5);assert.equal((await icon(trigger.locator('svg').last(),'chevron')).size,13)
  const before=await page.evaluate(()=>window.fixture.value)
  const bold=palette.locator('[data-format="bold"]');assert.equal(await bold.evaluate(n=>getComputedStyle(n).color),theme==='dark'?'rgb(125, 186, 255)':'rgb(35, 131, 226)');
  if(!coarse){await bold.hover();await bold.evaluate(n=>Promise.all(n.getAnimations().map(a=>a.finished)));assert.equal(await bold.evaluate(n=>getComputedStyle(n).backgroundColor),theme==='dark'?'rgb(57, 57, 55)':'rgb(243, 243, 242)');await page.mouse.move(1,1)}
  await trigger.click();await menu.waitFor();assert.equal(await trigger.getAttribute('aria-expanded'),'true');assert.deepEqual(await menu.locator('[data-convert]').evaluateAll(ns=>ns.map(n=>n.dataset.convert)),types)
  for(const id of types)assert.equal((await icon(menu.locator('[data-convert="'+id+'"] > svg').first(),id==='heading'?'h3':id)).size,16.5)
  const current=menu.locator('[aria-current="true"]');assert.equal(await current.getAttribute('data-convert'),'paragraph');assert.ok(await current.isDisabled());assert.equal((await icon(current.locator('svg').last(),'check')).size,14)
  const a=await menu.boundingBox(),b=await palette.boundingBox();assert.equal(b.width,coarse?250:185);assert.equal(a.width,coarse?252:202);assert.ok(a.x>=0&&a.y>=0&&a.x+a.width<=viewport.width+1&&a.y+a.height<=viewport.height+1);assert.ok(b.x>=0&&b.y>=0&&b.x+b.width<=viewport.width+1&&b.y+b.height<=viewport.height+1);assert.ok(a.x>=b.x+b.width||b.x>=a.x+a.width||a.y>=b.y+b.height||b.y>=a.y+a.height,'type menu overlaps panel')
  await page.mouse.move(1,1);await shot(theme+'-'+viewport.width+(coarse?'-touch':'')+'-expanded');
  await trigger.click();await menu.waitFor({state:'hidden'});await shot(theme+'-'+viewport.width+(coarse?'-touch':'')+'-selection')
  assert.equal(await page.evaluate(()=>window.fixture.value),before)
  const fullText='先查看退出状态，再决定是否重试。'
  const whole=pane.locator('p').filter({hasText:fullText}).first()
  await whole.click();await page.keyboard.press('Home');await page.keyboard.press('Shift+End');await palette.waitFor()
  await trigger.click();await menu.waitFor();assert.ok(await menu.locator('button:not(:disabled)').count()>=5)
  await page.mouse.move(1,1);await shot(theme+'-'+viewport.width+(coarse?'-touch':'')+'-whole-paragraph')
  await trigger.click();await menu.waitFor({state:'hidden'})
  await page.keyboard.press('Alt+Shift+f');assert.ok(await trigger.evaluate(el=>document.activeElement===el));await page.keyboard.press('ArrowRight');await menu.waitFor();const focused=menu.locator('button:focus');assert.equal(await focused.count(),1);assert.notEqual(await focused.evaluate(el=>getComputedStyle(el).outlineStyle),'none');await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});await page.keyboard.press('Escape');await palette.waitFor({state:'hidden'})
  if(shotDir)await main.screenshot({path:join(shotDir,theme+'-'+viewport.width+'-editor-toolbar.png')})
  if(!coarse){await shortSelect();await bold.click();await page.waitForFunction(s=>window.fixture.value===s,md.replace('**printf**','printf'));await page.keyboard.press('Control+z');await page.waitForFunction(s=>window.fixture.value===s,md);await page.keyboard.press('Control+y');await page.waitForFunction(s=>window.fixture.value===s,md.replace('**printf**','printf'))}
  assert.deepEqual(errors,[]);console.log('PASS',theme,viewport.width+'x'+viewport.height,'coarse='+coarse,'exact SVG artwork, 2x5 grid, available commands, states, placement, keyboard navigation and editor fidelity')
 } finally {await page.close()}
}
try{await check('light',{width:1100,height:680});if(!fast){await check('dark',{width:1100,height:680});await check('light',{width:360,height:740},true)}}finally{await browser.close()}
