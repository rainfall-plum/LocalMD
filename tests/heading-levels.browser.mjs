// Real Chrome, actual host and accepted original-file writes in an isolated vault.
import assert from 'node:assert/strict'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-heading-levels-')),notes=path.join(tmp,'notes'),readonly=path.join(tmp,'readonly')
const cfg=loadConfig('localmd.example.yaml')
cfg.roots=[{id:'notes',path:notes,access:'edit'},{id:'readonly',path:readonly,access:'read'}]
Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save={...cfg.save,mode:'manual',draftDelayMs:500,draftMaxWaitMs:1000};cfg.lan.sharesFile=path.join(tmp,'shares.yaml')
const fence=String.fromCharCode(96).repeat(3)
const original='# One\n\nLeft neighbor.\n\n## Two\n\nRight neighbor.\n\n### Three\n\nMiddle body.\n\n###### Six\n\n'+fence+'md\n## fake\n'+fence+'\n\nTail sentinel.\n'
const promoted=original.replace('## Two','# Two').replace('### Three','## Three').replace('###### Six','##### Six')
const demoted=promoted.replace('# One','## One').replace('# Two','## Two').replace('## Three','### Three').replace('##### Six','###### Six')
const bytes=s=>Buffer.from('\uFEFF'+s.replaceAll('\n','\r\n'))
const errors=[],external=[],requests=[],records=[]
let service,browser,ctx,page,origin
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const mark=message=>{records.push(message);console.log('PASS '+message)}
const modes=[['wysiwyg','所见即所得'],['ir','即时渲染'],['sv','分屏预览']]
const frame=()=>page.frameLocator('iframe.lmd-editor')
const surface=mode=>mode==='sv'?frame().locator('textarea.vditor-sv:visible'):frame().locator('.vditor-'+mode+' > .vditor-reset:visible')
const ready=async(mode)=>{await frame().locator('html[data-mode='+mode+']').waitFor();await surface(mode).waitFor();await frame().locator('#editor:not(.locked)').waitFor()}
const open=async(name)=>{await page.keyboard.press('Control+k');await page.getByRole('combobox').first().fill(name+'.md');await page.getByRole('option').filter({hasText:name+'.md'}).first().click();await page.waitForFunction(name=>document.title===name,name);await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()}
const choose=async(mode,label)=>{await page.getByRole('button',{name:label,exact:true}).click();await ready(mode)}
const htrigger=()=>frame().locator('button[data-type=headings]')
const expand=()=>frame().getByRole('button',{name:'展开标题级别菜单',exact:true})
const menu=()=>frame().locator('#lmd-heading-levels')
const button=action=>frame().locator('button[data-lmd-heading-action='+action+']')
async function points(mode,heading=false){
  const pane=surface(mode)
  if(mode==='sv'){
    await pane.click();await page.keyboard.press('Control+Home')
    if(!heading)for(let i=0;i<2;i++)await page.keyboard.press('ArrowDown')
  }else await pane.locator(heading?'h1,h2,h3,h4,h5,h6':'p').first().click()
}
async function action(mode,name,method='pointer',onTitle=false){
  await points(mode,onTitle)
  if(method==='keyboard'){
    await htrigger().focus();await page.keyboard.press('ArrowDown')
    await menu().waitFor()
    await page.keyboard.press('End')
    if(name==='promote')await page.keyboard.press('ArrowUp')
    if(name==='promote'||name==='demote')await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
  }else{
    // Native H toggles a current heading off. Wait for its debounced state
    // when testing regular paragraph entry; the chevron remains reachable
    // even inside an existing title.
    if(!onTitle&&mode!=='sv')await frame().locator('button[data-type=headings]:not(.vditor-menu--current)').waitFor({timeout:3000})
    await (onTitle?expand():htrigger()).click()
    await button(name).waitFor();const rect=await menu().evaluate(el=>{const b=el.getBoundingClientRect();return {top:b.top,bottom:b.bottom,left:b.left,right:b.right,w:innerWidth,h:innerHeight}})
    assert.ok(rect.top>=0&&rect.left>=-1&&rect.bottom<=rect.h+1&&rect.right<=rect.w+1,'heading menu stays in editor viewport '+JSON.stringify(rect));await button(name).click()
  }
}
// Compare the opt-in menu to the ordinary H control. A native UA button
// background/border or a narrower target should never return.
async function toolbarStyle(){
  return expand().evaluate(el=>{
    const h=el.parentElement.querySelector('button[data-type=headings]')
    const measure=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {x:r.x,y:r.y,w:r.width,h:r.height,background:s.backgroundColor,color:s.color,border:s.borderWidth,radius:s.borderRadius,shadow:s.boxShadow,cursor:s.cursor,outline:s.outlineWidth,focus:e.matches(':focus-visible'),hit:e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}}
    const svg=el.querySelector('svg')?.getBoundingClientRect()
    return {button:measure(el),heading:measure(h),icon:svg?{w:svg.width,h:svg.height,x:svg.x,y:svg.y}:null,expanded:el.getAttribute('aria-expanded'),disabled:el.disabled,theme:document.documentElement.dataset.theme}
  })
}
function plainToolbar(s){
  const b=s.button,h=s.heading,i=s.icon
  assert.equal(b.w,h.w);assert.equal(b.h,h.h);assert.equal(b.w,29);assert.equal(b.h,29)
  assert.ok(Math.abs(b.x-h.x-h.w)<1&&Math.abs(b.y-h.y)<1&&b.hit,JSON.stringify(s))
  assert.equal(b.border,'0px');assert.equal(b.shadow,'none');assert.equal(b.radius,h.radius)
  assert.ok(i&&i.w===14&&i.h===14&&Math.abs(i.x+i.w/2-b.x-b.w/2)<1&&Math.abs(i.y+i.h/2-b.y-b.h/2)<1,JSON.stringify(s))
}
async function theme(name,theme){
  await page.setViewportSize({width:1440,height:900})
  await page.getByRole('button',{name:'设置',exact:true}).first().click()
  const dialog=page.getByRole('dialog',{name:'设置',exact:true})
  await dialog.getByRole('tab',{name:'外观',exact:true}).click()
  await dialog.getByRole('radio',{name,exact:true}).click()
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
  await frame().locator('html[data-theme='+theme+']').waitFor({state:'attached'})
}
async function actualLevels(mode){
  if(mode==='sv'){
    const s=await surface(mode).inputValue()
    return [...s.matchAll(/^(#{1,6}) (?:One|Two|Three|Six)\b/gm)].map(m=>m[1].length)
  }
  return surface(mode).locator('h1,h2,h3,h4,h5,h6').evaluateAll(nodes=>nodes.map(h=>Number(h.tagName[1])))
}
async function expectLevels(mode,want){
  for(let i=0;i<35;i++){if(JSON.stringify(await actualLevels(mode))===JSON.stringify(want))return;await sleep(80)}
  assert.deepEqual(await actualLevels(mode),want,mode+' actual levels')
}
async function save(mode,file,text){
  await points(mode)
  const sent=page.waitForResponse(r=>r.request().method()==='PUT'&&/\/api\/docs\/[^/]+\/content$/.test(new URL(r.url()).pathname),{timeout:12000})
  await page.keyboard.press('Control+s');const r=await sent;assert.equal(r.status(),200)
  for(let i=0;i<35;i++){if((await readFile(file)).equals(bytes(text)))break;await sleep(80)}
  assert.deepEqual(await readFile(file),bytes(text),'exact original-file bytes')
  await page.waitForTimeout(180)
}
try{
  await mkdir(notes);await mkdir(readonly)
  for(const [mode] of modes)await writeFile(path.join(notes,mode+'.md'),bytes(original))
  await writeFile(path.join(notes,'mixed.md'),bytes('Left.\n\nSetext #\n---\n\n## Last\n\nTail.\n'))
  await writeFile(path.join(notes,'narrow.md'),bytes(original))
  await writeFile(path.join(notes,'sv-clean.md'),bytes(demoted))
  await writeFile(path.join(readonly,'read-only.md'),bytes(original))
  cfg.server.port=await new Promise((resolve,reject)=>{import('node:net').then(({createServer})=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})})
  service=await createServer(cfg);origin=await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  ctx=await browser.newContext({viewport:{width:1440,height:900}})
  await ctx.route(url=>/^https?:/.test(url.href)&&url.origin!==origin,r=>{external.push(r.request().url());return r.abort()})
  await ctx.addInitScript(()=>{if(window===parent&&localStorage.getItem('localmd.ui.allowMarkdownConversion')===null)localStorage.setItem('localmd.ui.allowMarkdownConversion','true')})
  page=await ctx.newPage();page.setDefaultTimeout(9000);page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(r.request().method()==='PUT'&&/\/api\/docs\/[^/]+\/content$/.test(new URL(r.url()).pathname))requests.push(r.status())})
  await page.goto(service.ticket());await page.getByRole('button',{name:'设置',exact:true}).first().waitFor()
  for(const [mode,label] of modes){
    const file=path.join(notes,mode+'.md')
    await page.setViewportSize(mode==='ir'?{width:1024,height:768}:{width:1440,height:900})
    await open(mode);await choose(mode,label);await expectLevels(mode,[1,2,3,6])
    await action(mode,'promote','pointer',true);await expectLevels(mode,[1,1,2,5])
    await points(mode);await page.keyboard.press('Control+z');await expectLevels(mode,[1,2,3,6])
    await page.keyboard.press('Control+y');await expectLevels(mode,[1,1,2,5])
    await action(mode,'demote','pointer');await expectLevels(mode,[2,2,3,6])
    await action(mode,'reset','keyboard');await expectLevels(mode,[1,2,3,6])
    assert.deepEqual(await readFile(file),bytes(original));mark(mode+' native pointer + keyboard, undo/redo, saturation and reset')
    await action(mode,'promote','pointer',true);await save(mode,file,promoted)
    // Real local title editing and local H4 selection, followed by reset.
    if(mode==='sv'){await surface(mode).click();await page.keyboard.press('Control+Home');for(let i=0;i<4;i++)await page.keyboard.press('ArrowDown')}
    else await surface(mode).locator('h1,h2,h3,h4,h5,h6').nth(1).click()
    await page.keyboard.press('End');await page.keyboard.insertText(' revised')
    await expand().click();await menu().locator('button[data-tag=h4]').click()
    await expectLevels(mode,[1,4,2,5])
    await action(mode,'reset','keyboard');await expectLevels(mode,[1,1,2,5])
    const revised=promoted.replace('# Two','# Two revised'),demotedRevised=demoted.replace('## Two','## Two revised')
    await save(mode,file,revised);mark(mode+' individual H4 and title text edit reset only the level')
    // A second demotion saved normally establishes the new original-file baseline.
    await action(mode,'demote','pointer',true);await save(mode,file,demotedRevised)
    await action(mode,'promote','pointer',true);await expectLevels(mode,[1,1,2,5])
    await action(mode,'reset','pointer',true);await expectLevels(mode,[2,2,3,6])
    assert.deepEqual(await readFile(file),bytes(demotedRevised));mark(mode+' accepted saves advance reset baseline, original-file BOM/CRLF preserved')
  }
  for(const [themeName,themeValue] of [['浅色','light'],['深色','dark']]){
    await theme(themeName,themeValue)
    for(const [mode,label] of modes){
      await open(mode);await choose(mode,label);await points(mode)
      await page.mouse.move(5,5)
      const normal=await toolbarStyle();plainToolbar(normal);assert.equal(normal.theme,themeValue);assert.equal(normal.expanded,'false')
      assert.equal(normal.button.background,normal.heading.background);assert.equal(normal.button.color,normal.heading.color);assert.equal(normal.button.cursor,'pointer')
      await expand().hover();const hover=await toolbarStyle();assert.notEqual(hover.button.background,normal.button.background)
      await expand().click();await menu().waitFor();assert.equal(await menu().locator('button[data-tag]').count(),6);assert.equal(await menu().locator('button[data-lmd-heading-action]:visible').count(),3)
      await page.mouse.move(5,5);const opened=await toolbarStyle();plainToolbar(opened);assert.equal(opened.expanded,'true');assert.equal(opened.button.background,hover.button.background)
      await page.keyboard.press('Escape');await menu().waitFor({state:'hidden'})
      await htrigger().focus();await page.keyboard.press('Tab');const focused=await toolbarStyle();assert.ok(focused.button.focus&&parseFloat(focused.button.outline)>=2,JSON.stringify(focused))
      await page.keyboard.press('ArrowDown');await menu().waitFor();await page.keyboard.press('Escape');await menu().waitFor({state:'hidden'});assert.equal((await toolbarStyle()).expanded,'false')
      mark(mode+' '+themeValue+' ordinary toolbar geometry, hover/open, real Tab and Escape')
    }
  }
  // At narrow viewport, all three global actions share one easy-to-hit row.
  // Their accessible names stay complete, even with compact visual labels.
  await page.setViewportSize({width:1440,height:900});await open('narrow');await choose('wysiwyg','所见即所得')
  await page.setViewportSize({width:390,height:844});await ready('wysiwyg')
  await points('wysiwyg');await page.mouse.move(5,5);plainToolbar(await toolbarStyle())
  for(const [name,label,want] of [
    ['promote','标题升档',[1,1,2,5]],['demote','标题降档',[2,2,3,6]],['reset','重置标题级别',[1,2,3,6]]
  ]){
    await points('wysiwyg',true);await expand().click();await menu().waitFor()
    const controls=await menu().locator('button[data-lmd-heading-action]').evaluateAll(nodes=>nodes.map(e=>{
      const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)
      return {x:r.left,y:r.top,w:r.width,h:r.height,hit:!!hit&&e.contains(hit)}
    }))
    assert.equal(controls.length,3);assert.ok(controls.every((b,i)=>b.w>=44&&b.h>=44&&b.hit&&Math.abs(b.y-controls[0].y)<1&&(!i||b.x>=controls[i-1].x+controls[i-1].w-1)),JSON.stringify(controls))
    await menu().getByRole('menuitem',{name:label,exact:true}).click();await expectLevels('wysiwyg',want)
  }
  await points('wysiwyg',true);await expand().focus();await page.keyboard.press('ArrowDown');await menu().waitFor()
  await page.keyboard.press('End');assert.equal(await menu().getByRole('menuitem',{name:'重置标题级别',exact:true}).evaluate(e=>document.activeElement===e),true)
  await page.keyboard.press('Escape');await menu().waitFor({state:'hidden'})
  assert.deepEqual(await readFile(path.join(notes,'narrow.md')),bytes(original))
  mark('390px compact heading actions: real pointer hit areas, accessible labels, keyboard End and Escape')
  await page.setViewportSize({width:1440,height:900})
  await page.getByRole('button',{name:'设置',exact:true}).first().click()
  let dialog=page.getByRole('dialog',{name:'设置',exact:true});await dialog.getByRole('tab',{name:'编辑与保存',exact:true}).click()
  let toggle=dialog.getByRole('switch',{name:'显示标题批量调整',exact:true});assert.equal(await toggle.getAttribute('aria-checked'),'true');await toggle.click();await page.keyboard.press('Escape')
  await expand().waitFor({state:'hidden'});await page.reload();await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await expand().waitFor({state:'hidden'})
  await ready('wysiwyg');await points('wysiwyg');await frame().locator('button[data-type=headings]:not(.vditor-menu--current)').waitFor();await htrigger().click();await menu().waitFor();assert.equal(await menu().locator('button[data-tag]:visible').count(),6);assert.equal(await menu().locator('button[data-lmd-heading-action]:visible').count(),0);await page.keyboard.press('Escape');await menu().waitFor({state:'hidden'})
  await page.getByRole('button',{name:'设置',exact:true}).first().click();dialog=page.getByRole('dialog',{name:'设置',exact:true});await dialog.getByRole('tab',{name:'编辑与保存',exact:true}).click()
  toggle=dialog.getByRole('switch',{name:'显示标题批量调整',exact:true});assert.equal(await toggle.getAttribute('aria-checked'),'false');await toggle.click();await page.keyboard.press('Escape');await expand().waitFor()
  mark('settings show/hide persists and preserves ordinary heading toolbar')
  // A failed original-file write cannot advance the reset baseline.
  await open('sv');await choose('sv','分屏预览');const svFile=path.join(notes,'sv.md')
  const savedCopy=await readFile(svFile)
  await action('sv','promote','pointer');await expectLevels('sv',[1,1,2,5])
  const failedRoute='**/api/docs/*/content';let failed=0,failedRequestId
  const deny=async r=>{if(r.request().method()==='PUT'){failed++;failedRequestId=r.request().postDataJSON()?.requestId;await r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'fixture write refused'})})}else await r.continue()}
  await page.route(failedRoute,deny);await points('sv')
  const failure=page.waitForResponse(r=>r.status()===503&&r.request().method()==='PUT')
  const unconfirmed=page.waitForResponse(r=>!!failedRequestId&&r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/operations/'+failedRequestId)
  await page.keyboard.press('Control+s');await failure
  const lookup=await unconfirmed;assert.equal(lookup.status(),404);assert.equal((await lookup.json()).code,'UNKNOWN_OPERATION')
  await page.waitForTimeout(500);await page.unroute(failedRoute,deny)
  assert.equal(failed,1);assert.deepEqual(await readFile(svFile),savedCopy)
  await action('sv','reset','pointer',true);await expectLevels('sv',[2,2,3,6]);assert.deepEqual(await readFile(svFile),savedCopy)
  mark('failed save does not advance accepted reset baseline')

  // An HTTP 503 with no confirmed operation receipt is not a clean buffer,
  // even after resetting its displayed headings to the previous saved text.
  await page.locator('section.banner').filter({hasText:'原文件保存结果待核对，当前内容仍保留。'}).waitFor()
  const externalText=demoted.replace('## Two','#### Two external')
  const actualBeforeExternal=await surface('sv').inputValue(),priorRequests=requests.length
  assert.deepEqual(bytes(actualBeforeExternal),savedCopy)
  const readExternal=page.waitForResponse(async r=>{
    if(r.request().method()!=='GET'||!r.ok()||!/\/api\/docs\/[^/]+$/.test(new URL(r.url()).pathname))return false
    try{return (await r.json()).text===externalText}catch{return false}
  },{timeout:15000})
  await writeFile(svFile,bytes(externalText));await readExternal
  await page.locator('section.banner').filter({hasText:'检测到外部修改，已保留双方内容。'}).waitFor()
  assert.equal(await surface('sv').inputValue(),actualBeforeExternal)
  assert.deepEqual(await actualLevels('sv'),[2,2,3,6])
  assert.deepEqual(await readFile(svFile),bytes(externalText));assert.equal(requests.length,priorRequests)
  assert.ok(await page.locator('section.banner').filter({hasText:'原文件保存结果待核对，当前内容仍保留。'}).isVisible())
  console.log('OBSERVED ambiguous 503 + unknown operation receipt + actual external GET -> explicit two-version conflict, retained local text, zero automatic original writes')
  mark('unknown save after reset does not accept external revision blindly')
  // A genuinely clean independent buffer must accept a new external reset baseline.
  await open('sv-clean');await choose('sv','分屏预览')
  const cleanFile=path.join(notes,'sv-clean.md')
  await expectLevels('sv',[2,2,3,6])
  assert.equal(await page.locator('section.banner').filter({hasText:'原文件保存结果待核对，当前内容仍保留。'}).isVisible(),false)
  await writeFile(cleanFile,bytes(externalText));await expectLevels('sv',[2,4,3,6])
  await action('sv','promote','pointer');await expectLevels('sv',[1,3,2,5]);await action('sv','reset','pointer',true);await expectLevels('sv',[2,4,3,6]);assert.deepEqual(await readFile(cleanFile),bytes(externalText));mark('clean external revision resets to new baseline')

  await open('mixed');await choose('sv','分屏预览')
  await action('sv','demote','pointer',true)
  assert.equal(await surface('sv').inputValue(),'Left.\n\n### Setext # #\n\n### Last\n\nTail.\n')
  await action('sv','reset','keyboard');assert.match(await surface('sv').inputValue(),/## Setext # #/) // level restored without rolling back title
  mark('Setext title with a literal closing hash is preserved')
  await open('read-only');await frame().locator('#editor.locked').waitFor();assert.ok(await expand().isDisabled());const disabled=await toolbarStyle();assert.equal(disabled.button.border,'0px');assert.equal(disabled.button.w,disabled.heading.w);assert.equal(disabled.button.cursor,'default');assert.equal(disabled.expanded,'false');assert.deepEqual(await readFile(path.join(readonly,'read-only.md')),bytes(original));mark('read-only document refuses bulk edits')
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.ok(requests.every(x=>x===200||x===503));assert.equal(requests.filter(x=>x===503).length,1);console.log(JSON.stringify({browser:browser.version(),checks:records.length,writes:requests.length,errors,external}))
}finally{
  await page?.close().catch(()=>{});await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await service?.close().catch(()=>{})
  const proof=await realpath(tmp);assert.equal(path.dirname(proof).toLowerCase(),(await realpath(tmpdir())).toLowerCase());assert.ok(path.basename(proof).startsWith('LocalMD-heading-levels-'))
  await rm(proof,{recursive:true,force:true,maxRetries:4,retryDelay:150})
}
