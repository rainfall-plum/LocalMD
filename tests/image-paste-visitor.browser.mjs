// Visitor UI display follow-up. Real built visitor + sandbox in Chrome, with
// an isolated HTTP fixture (server-side LAN authorization is tested separately
// by lan-server.test.mjs using actual loopback listeners).
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import sharp from 'sharp'
const web=path.resolve(process.argv[2]||'dist/web')
const png=await sharp({create:{width:1600,height:640,channels:3,background:'#52819f'}}).png().toBuffer()
const sha=createHash('sha256').update(png).digest('hex'),ref='localmd-asset:'+sha,marker='#localmd-scale=85'
const doc={id:'1'.repeat(32),rootId:'qa',path:'Shared.md',title:'Shared'}
const body='# Shared\n\n![Original]('+ref+' "Normal title")\n\n![Scaled]('+ref+marker+' "Scaled title")\n\n![Scaled2]('+ref+marker+')\n\n![Literal malformed](foo.png'+marker+')\n\n![External](https://example.invalid/6f/'+sha+'.png'+marker+')\n'
let published=true,browser
const trace=[],errors=[],measurements=[]
const server=http.createServer(async(req,res)=>{
  try{
    const u=new URL(req.url,'http://localhost'),p=u.pathname
    trace.push({method:req.method,path:p,query:u.searchParams.get('path')})
    const send=(v,etag)=>{res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');if(etag)res.setHeader('ETag',etag);res.end(JSON.stringify(v))}
    if(p==='/api/visitor/catalog')return send({roots:[{id:doc.rootId}],docs:published?[doc]:[]},published?'"pub"':'"revoked"')
    if(p==='/api/visitor/docs/'+doc.id+'/images'){
      if(!published||u.searchParams.get('path')!==ref){res.writeHead(404).end();return}
      res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store'}).end(png);return
    }
    if(p==='/api/visitor/docs/'+doc.id){
      if(!published){res.writeHead(404).end();return}
      return send({...doc,text:body},'"body"')
    }
    const rel=p==='/'?'visitor.html':p.slice(1)
    if(!/^(visitor\.html|editor\.html|favicon\.svg|assets\/[\w.-]+)$/.test(rel)){res.writeHead(404).end();return}
    const text=await fs.readFile(path.join(web,rel)),types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}
    res.writeHead(200,{'Content-Type':types[path.extname(rel)]}).end(text)
  }catch{res.writeHead(500).end()}
})
try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const origin='http://127.0.0.1:'+server.address().port
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  const p=await browser.newPage({viewport:{width:1440,height:900}})
  p.on('pageerror',e=>errors.push(e.message))
  await p.route(u=>/^https?:/.test(u.href)&&u.origin!==origin,r=>{errors.push('external request');return r.abort()})
  await p.goto(origin+'/?doc='+doc.id)
  const reader=p.locator('iframe[title="Markdown 阅读器"]'),f=()=>p.frameLocator('iframe[title="Markdown 阅读器"]')
  const img=alt=>f().locator('.vditor-preview img[alt="'+alt+'"]')
  await p.waitForFunction(()=>document.querySelector('iframe[title="Markdown 阅读器"]')?.getAttribute('aria-busy')==='false')
  for(const alt of ['Original','Scaled','Scaled2'])await img(alt).locator('xpath=self::*[starts-with(@src,"blob:")]').waitFor()
  for(const width of [1440,1024]){
    await p.setViewportSize({width,height:900})
    const rows=await Promise.all(['Original','Scaled','Scaled2'].map(alt=>img(alt).evaluate(async im=>{
      await im.decode();const r=im.getBoundingClientRect();return {w:r.width,h:r.height,nw:im.naturalWidth,nh:im.naturalHeight,title:im.title,scale:im.hasAttribute('data-lmd-paste-scale')}
    })))
    assert.equal(rows[0].scale,false);assert.equal(rows[0].title,'Normal title')
    assert.equal(rows[1].scale,true);assert.equal(rows[1].title,'Scaled title')
    for(const row of rows.slice(1)){
      assert.ok(Math.abs(row.w/rows[0].w-.85)<.018);assert.ok(Math.abs(row.h/rows[0].h-.85)<.018)
      assert.equal(row.nw,1600);assert.equal(row.nh,640)
    }
    measurements.push({width,rows})
  }
  const physical=trace.filter(x=>x.path.endsWith('/images')&&x.query===ref)
  assert.equal(physical.length,1,'all valid references use one normalized physical visitor GET')
  assert.ok(!trace.some(x=>x.query===ref+marker),'no metadata fragment sent as a physical read path')
  assert.ok(trace.some(x=>x.query==='foo.png'+marker),'malformed ordinary filename is not normalized')
  assert.ok(!trace.some(x=>x.query?.startsWith('https:')),'external path blocked before visitor API')
  assert.equal(await img('Literal malformed').evaluate(im=>im.hasAttribute('data-lmd-paste-scale')),false)
  await img('Scaled').click();const viewer=f().locator('dialog#lmd-zoom[open] img');await viewer.waitFor()
  assert.deepEqual(await viewer.evaluate(async im=>{await im.decode();return [im.naturalWidth,im.naturalHeight]}),[1600,640])
  await p.keyboard.press('Delete');assert.equal(await img('Scaled').count(),1)
  await p.keyboard.press('Escape');assert.equal(await f().locator('#lmd-image-selection:visible').count(),0)
  published=false
  await p.waitForTimeout(550);await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await reader.waitFor({state:'detached',timeout:8000})
  assert.ok(!trace.some(x=>x.method!=='GET'))
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({pass:true,measurements,requests:trace.filter(x=>x.path.startsWith('/api/')),errors}))
}finally{
  await browser?.close();await new Promise(r=>server.close(r))
}
