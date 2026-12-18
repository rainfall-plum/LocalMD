/** Document-image dialog sizes should follow its content, without shrinking actual previews or diffs.
 * Run after build: node tests/popup-gallery-layout.browser.mjs [evidence-directory]
 * Only disposable files and an ephemeral loopback service are used. */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'

const out = process.argv[2]
const dir = await mkdtemp(path.join(tmpdir(),'localmd-gallery-layout-'))
const notes = path.join(dir,'notes'), original = new Map()
let service, browser
try {
  await mkdir(notes)
  for(let i=0; i<5; i++) await sharp({ create:{ width:460,height:220,channels:3,background:['#6ba3a1','#65839a','#bd8c76','#b69d68','#88936c'][i] } }).png().toFile(path.join(notes,'sample-'+i+'.png'))
  for(const n of [0,1,2,5]) {
    const file = 'case-'+n+'.md', source = '# Case '+n+'\n\n'+Array.from({length:n},(_,i)=>'![sample '+i+'](sample-'+i+'.png)').join('\n\n')+'\n'
    original.set(file,source); await writeFile(path.join(notes,file),source)
  }
  const broken='case-broken.md', brokenSrc='# Broken\n\n![unavailable](missing.png)\n'
  original.set(broken,brokenSrc);await writeFile(path.join(notes,broken),brokenSrc)
  await utimes(path.join(notes,'case-1.md'),new Date(),new Date(Date.now()+5000))
  const reserve=net.createServer()
  await new Promise((res,rej)=>{reserve.once('error',rej);reserve.listen(0,'127.0.0.1',res)})
  const port=reserve.address().port;await new Promise(r=>reserve.close(r))
  const cfg=loadConfig('localmd.example.yaml');cfg.server.port=port;cfg.roots=[{id:'samples',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
  service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
  browser=await chromium.launch({channel:'chrome',headless:true})
  const results=[]
  if(out) await mkdir(out,{recursive:true})
  for(const [width,height,colorScheme] of [[1440,900,'light'],[390,844,'dark'],[844,390,'light']]){
    const ctx=await browser.newContext({viewport:{width,height},colorScheme})
    const page=await ctx.newPage();page.setDefaultTimeout(11000)
    await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
    await page.goto(service.ticket());await page.frameLocator('iframe').locator('html[data-mode=wysiwyg]').waitFor({state:'attached'})
    const menu=()=>page.getByRole('button',{name:'更多',exact:true}), dialog=()=>page.locator('dialog[open]')
    const snap=async(name)=>{if(out)await page.screenshot({path:path.join(out,width+'-'+name+'.png')})}
    const open=async(id)=>{
      await page.keyboard.press('Control+k')
      const search=page.getByRole('combobox',{name:'搜索文件'});await search.fill('case-'+id+'.md');await page.getByRole('option').first().waitFor();await search.press('Enter')
      await page.locator('.breadcrumb [aria-current=page]').filter({hasText:'case-'+id+'.md'}).waitFor()
      await menu().click();await page.getByRole('menuitem',{name:'文档图片',exact:true}).click()
      await dialog().getByRole('heading',{name:'文档图片',exact:true}).waitFor()
    }
    for(const n of [0,1,2,5,'broken']){
      await open(n)
      if(n==='broken') await dialog().locator('article .bad').first().waitFor()
      else if(n) await dialog().getByRole('button',{name:/^预览 sample-/}).nth(n-1).waitFor()
      else await dialog().locator('.empty-panel').waitFor()
      const geom=await dialog().evaluate(d=>{
        const box=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}}
        const body=d.querySelector('.dialog-content'),article=d.querySelector('article'),thumb=d.querySelector('.image-thumb'),label=d.querySelector('.gallery-path'),close=d.querySelector('.panel-close')
        return {panel:box(d),inner:body.clientWidth,card:article&&box(article),thumb:thumb&&box(thumb),label:label&&box(label),close:box(close),bodyScrollX:body.scrollWidth-body.clientWidth}
      })
      assert(geom.panel.x>=0&&geom.panel.y>=0&&geom.panel.right<=width+1&&geom.panel.bottom<=height+1,'fits viewport')
      assert(geom.bodyScrollX<=1,'no sideways scrolling')
      if(n===0||n===1||n===2||n==='broken') assert(geom.panel.w<=510,'small libraries stay compact')
      if(n===5&&width>=800) assert(geom.panel.w>=750,'the multi-image grid keeps its wide layout')
      if(n===1){
        assert(geom.card.w/geom.inner>.86,'single image is not left in one of multiple empty columns')
        if(width>=480)assert(geom.label.x>=geom.thumb.right&&geom.label.y<geom.thumb.bottom,'caption is beside its thumbnail')
        await snap('single')
        const thumb=dialog().getByRole('button',{name:'预览 sample-0.png'})
        await thumb.click();await dialog().getByRole('heading',{name:'图片预览'}).waitFor()
        if(width>=800)assert((await dialog().boundingBox()).width>=750,'wide preview')
        await dialog().getByRole('button',{name:'查看原始尺寸'}).click()
        assert.equal(await dialog().getByRole('img').evaluate(el=>el.getBoundingClientRect().width),460)
        await page.keyboard.press('Escape');assert(await thumb.evaluate(el=>document.activeElement===el))
        if(await dialog().getByRole('button',{name:'改用集中副本'}).isEnabled()){
          await dialog().getByRole('button',{name:'改用集中副本'}).click();await dialog().getByRole('heading',{name:'确认图片引用'}).waitFor()
          if(width>=800)assert((await dialog().boundingBox()).width>=750,'wide comparison')
          await page.keyboard.press('Escape')
        }
      }
      if(n===5)await snap('many')
      results.push({width,height,colorScheme,n,geom})
      await page.keyboard.press('Escape');await dialog().waitFor({state:'hidden'})
    }
    await ctx.close()
  }
  for(const [file,source] of original)assert.equal(await readFile(path.join(notes,file),'utf8'),source)
  if(out)await writeFile(path.join(out,'sizes.json'),JSON.stringify(results,null,2))
  console.log('Passed gallery layout: '+results.length+' states; '+browser.version())
} finally {
  await browser?.close();await service?.close();await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:400})
}
