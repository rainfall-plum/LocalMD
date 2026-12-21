// Full browser test for tables in the compiled owner app and the actual guest reader.
// Use a disposable file, catalog, profile and loopback ports; never read real notes.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import net from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const project=process.cwd(), build=path.resolve(process.env.LOCALMD_STAGED_ROOT || project)
const web=path.join(build,'dist/web')
const built=name=>import(pathToFileURL(path.join(build,'dist/server',name+'.js')).href)
const [{loadConfig},{createServer},{LanPolicy},{createVisitorRoutes},{Storage}]=await Promise.all(
  ['config','server','lan-policy','lan-server','storage'].map(built))
const out=process.env.LOCALMD_TABLE_VISUAL_OUT
const root=await mkdtemp(path.join(tmpdir(),'LocalMD-table-visual-')), notes=path.join(root,'notes'), name='表格视图.md'
const file=path.join(notes,name), configFile=path.join(root,'config.yaml'), shares=path.join(root,'shares.yaml')
const inline=s=>String.fromCharCode(96)+s+String.fromCharCode(96)
const line=cells=>'| '+cells.join(' | ')+' |'
const widthFixture=18
const body=[
  '# 表格视图',
  [line(['左对齐','居中','右对齐']),line([':---',':---:','---:']),
   line(['甲方 🧩','等待 \\| 已处理','42']),line(['**加粗**',inline('printf(42)'),'[详情](#附注)']),
   line(['金鱼 🚲','第二段','123456'])].join('\n'),
  '## 宽表格',
  [line(Array.from({length:widthFixture},(_,i)=>'分组 '+(i+1))),line(Array(widthFixture).fill('---')),
   line(Array.from({length:widthFixture},(_,i)=>i===widthFixture-1?'末列可读':'可滚动资料 '+String(i+1).padStart(2,'0')))].join('\n'),
  '## 附注','表格结束后的正文。'
].join('\n\n')+'\n'
const expectedBytes=Buffer.from('\uFEFF'+body.replaceAll('\n','\r\n'))
let owner,guest,store,browser
const modes=[
  ['wysiwyg','所见即所得','.vditor-wysiwyg > .vditor-reset:visible'],
  ['ir','即时渲染','.vditor-ir > .vditor-reset:visible'],
  ['split','分屏预览','.vditor-preview > .vditor-reset:visible'],
  ['owner-reader','阅读模式','.vditor-preview > .vditor-reset:visible'],
]
const matrix=[[1440,900,'light'],[1024,768,'light'],[1024,768,'dark'],[390,844,'dark']]
const metrics=[],faults=[],external=[],writes=[]
function sample(t){
  // Vditor keeps hidden escape markers for serialization. Measure the rendered text.
  const s=e=>{
    const visible=node=>{
      if(node.nodeType===Node.TEXT_NODE)return node.textContent
      if(node.nodeType!==Node.ELEMENT_NODE || !node.getBoundingClientRect().width)return ''
      const style=getComputedStyle(node)
      if(style.display==='none'||style.visibility==='hidden'||style.fontSize==='0px')return ''
      return Array.from(node.childNodes,visible).join('')
    }
    return visible(e).replace(/\u200b/g,'').trim()
  }
  const align=e=>getComputedStyle(e).textAlign.replace(/^-webkit-/, '')
  const box=t.getBoundingClientRect(), root=t.closest('.vditor-reset'),pane=root.getBoundingClientRect()
  return {
    headers:[...t.querySelectorAll('th')].map(s),
    rows:[...t.querySelectorAll('tbody tr')].map(r=>[...r.cells].map(s)),
    alignment:[...t.querySelectorAll('tr')].map(r=>[...r.cells].map(align)),
    formatted:[...t.querySelectorAll('td :is(strong,code,a,.vditor-ir__link)')].map(e=>e.matches('.vditor-ir__link')
      ? ['A',s(e),e.parentElement.querySelector('.vditor-ir__marker--link')?.textContent]
      : [e.tagName,s(e),e.hasAttribute('href')?decodeURIComponent(e.getAttribute('href')):null]),
    visibleRows:[...t.querySelectorAll('tr')].map(r=>{const b=r.getBoundingClientRect();return b.height>0&&b.top>=Math.max(0,pane.top)-1&&b.bottom<=Math.min(innerHeight,pane.bottom)+1}),
    client:t.clientWidth,scroll:t.scrollWidth,viewport:innerWidth,
    documentScroll:document.documentElement.scrollWidth-document.documentElement.clientWidth,
    areaScroll:root.scrollWidth-root.clientWidth,
    horizontalFit:box.left>=Math.max(0,pane.left)-1&&box.right<=Math.min(innerWidth,pane.right)+1,
  }
}
async function inspect(page,frame,pane,view,key){
  const tables=pane.locator('table')
  await tables.nth(1).waitFor()
  // Reading mode replaces the editor DOM after its initial layout.
  await pane.evaluate(async el=>{
    await document.fonts.ready
    await new Promise(resolve=>{
      let timer
      const observer=new MutationObserver(settle)
      function settle(){
        clearTimeout(timer)
        timer=setTimeout(()=>{observer.disconnect();resolve()},160)
      }
      observer.observe(el,{childList:true,subtree:true})
      settle()
    })
  })
  assert.equal(await tables.count(),2,key+' exactly two visible tables')
  const normal=tables.first(), wide=tables.last()
  await normal.scrollIntoViewIfNeeded()
  const n=await normal.evaluate(sample)
  assert.deepEqual(n.headers,['左对齐','居中','右对齐'],key)
  assert.deepEqual(n.rows,[['甲方 🧩','等待 | 已处理','42'],['加粗','printf(42)','详情'],['金鱼 🚲','第二段','123456']],key)
  assert.deepEqual(n.alignment,Array.from({length:4},()=>['left','center','right']),key+' alignment for header and data')
  assert.deepEqual(n.formatted,[['STRONG','加粗',null],['CODE','printf(42)',null],['A','详情','#附注']],key)
  assert.ok(n.visibleRows.every(Boolean),key+' rows not clipped vertically '+JSON.stringify(n.visibleRows))
  assert.ok(n.horizontalFit&&n.areaScroll<=1&&n.documentScroll<=1,key+' no broad overflow '+JSON.stringify(n))
  if(out&&key.endsWith('1440-light'))await page.screenshot({path:path.join(out,key+'.png'),animations:'disabled'})

  await wide.scrollIntoViewIfNeeded()
  const w=await wide.evaluate(sample)
  assert.equal(w.headers.length,widthFixture,key)
  assert.equal(w.rows.length,1,key)
  assert.equal(w.rows[0].length,widthFixture,key)
  assert.ok(w.visibleRows.every(Boolean),key+' wide rows vertically visible')
  assert.ok(w.horizontalFit&&w.areaScroll<=1&&w.documentScroll<=1&&w.scroll>w.client,key+' overflow must stay on the table '+JSON.stringify(w))
  await wide.hover()
  // Wheel the actual table to its right edge, then require the last cell to
  // receive hit tests there. Changing a hidden scrollLeft alone proves little.
  await page.mouse.wheel(4000,0)
  const right=wide.locator('tbody td').last()
  let pos
  for(let i=0;i<20;i++){
    pos=await right.evaluate(e=>{
      const t=e.closest('table'),b=e.getBoundingClientRect(),p=t.getBoundingClientRect()
      const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)
      return {left:t.scrollLeft, max:t.scrollWidth-t.clientWidth, fits:b.left>=p.left-1&&b.right<=p.right+1, hit:e.contains(hit)}
    })
    if(pos.max-pos.left<3)break
    await page.waitForTimeout(50)
  }
  assert.ok(pos.left>0&&pos.max-pos.left<3&&pos.fits&&pos.hit,key+' last column is reachable by wheel '+JSON.stringify(pos))
  assert.equal((await right.textContent()).trim(),'末列可读')
  if(view==='split')assert.equal(await frame.locator('textarea.vditor-sv:visible').inputValue(),body,key+' split editor keeps exact Markdown')
  if(view.endsWith('reader')){
    assert.equal(await frame.locator('[contenteditable=true]:visible, textarea.vditor-sv:visible').count(),0,key+' reader is not editable')
    assert.equal(await page.getByRole('button',{name:/保存文档|接管编辑|所见即所得/}).count(),0,key+' reader hides edit controls')
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth<=1),key+' host does not scroll sideways')
  metrics.push({key,normal:{client:n.client,scroll:n.scroll,alignment:n.alignment,visibleRows:n.visibleRows},wide:{client:w.client,scroll:w.scroll,offset:pos.left,lastCellHit:pos.hit}})
  console.log('PASS',key,JSON.stringify(metrics.at(-1).wide))
}
function observe(p,origin){
  p.on('pageerror',e=>faults.push(e.message))
  p.on('request',r=>{
    const u=new URL(r.url())
    if(u.origin===origin && /^\/api\//.test(u.pathname) && !['HEAD','GET'].includes(r.method()) && /\/(?:content|drafts?)(?:\/|$)/.test(u.pathname))writes.push([r.method(),u.pathname])
  })
}
try{
  await mkdir(notes);if(out)await mkdir(out,{recursive:true})
  const base={roots:[{id:'qa',path:notes,access:'edit'}], storage:{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')},save:{mode:'manual'},ui:{mode:'wysiwyg'},plantuml:{enabled:false}}
  await writeFile(file,expectedBytes);const before=await stat(file)
  await writeFile(configFile,JSON.stringify(base))
  await writeFile(shares,JSON.stringify({version:1,enabled:true,files:[{root:'qa',path:name}],folders:[],excludeFiles:[]}))
  const config=loadConfig(configFile)
  const socket=net.createServer()
  await new Promise((ok,fail)=>socket.once('error',fail).listen(0,'127.0.0.1',ok))
  config.server.port=socket.address().port;await new Promise(ok=>socket.close(ok))
  process.chdir(build)
  owner=await createServer(config);await owner.app.listen({host:'127.0.0.1',port:config.server.port})
  // The real visitor app and policy routes listen only on an isolated published port.
  await writeFile(configFile,JSON.stringify({...base,roots:[{id:'qa',path:notes,access:'read'}],
    storage:{stateDir:path.join(root,'guest-state'),imageDir:path.join(root,'guest-images')}}))
  store=new Storage(loadConfig(configFile));await store.start()
  guest=await createVisitorRoutes({files:store,policy:new LanPolicy(shares),web})
  const guestUrl=await guest.listen({host:'127.0.0.1',port:0}), avail=new Set([owner.origin,new URL(guestUrl).origin])
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  for(const [width,height,theme] of matrix){
    const context=await browser.newContext({viewport:{width,height},colorScheme:theme})
    context.setDefaultTimeout(12000)
    await context.route(u=>/^https?:/.test(u.href)&&!avail.has(u.origin),r=>{external.push(r.request().url());return r.abort()})
    try{
      const p=await context.newPage();observe(p,owner.origin)
      await p.goto(owner.ticket());await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
      const f=p.frameLocator('iframe.lmd-editor')
      await f.locator('html[data-theme='+theme+']').waitFor({state:'attached'})
      for(const [view,label,sel] of modes){
        if(view==='owner-reader'){
          await p.getByRole('button',{name:'更多',exact:true}).click()
          await p.getByRole('menuitemcheckbox',{name:label,exact:true}).click()
          await f.locator('html[data-reading=yes]').waitFor({state:'attached'})
        }else{
          await p.getByRole('button',{name:label,exact:true}).click()
          await f.locator('html[data-mode='+(view==='split'?'sv':view)+']').waitFor({state:'attached'})
          assert.equal(await f.locator('#guard:visible').count(),0,view+' normal table fixture needs no source conversion approval')
        }
        await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
        await inspect(p,f,f.locator(sel),view,view+'-'+width+'-'+theme)
      }
      await p.close()
      const g=await context.newPage();observe(g,new URL(guestUrl).origin)
      await g.goto(guestUrl)
      if(width===390)await g.getByRole('button',{name:'打开目录'}).click()
      await g.locator('a[data-doc-id]').first().click()
      const gf=g.frameLocator('iframe[title="Markdown 阅读器"]')
      await gf.locator('html[data-reading=yes][data-theme='+theme+']').waitFor({state:'attached'})
      await inspect(g,gf,gf.locator('.vditor-preview > .vditor-reset:visible'),'guest-reader','guest-reader-'+width+'-'+theme)
    }finally{await context.close()}
  }
  assert.deepEqual(faults,[])
  assert.deepEqual(external,[])
  assert.deepEqual(writes,[])
  const after=await stat(file)
  assert.equal(after.mtimeMs,before.mtimeMs,'browsing does not rewrite the file')
  assert.deepEqual(await readFile(file),expectedBytes,'preserves the fixture BOM, CRLF and every source byte')
  if(out)await writeFile(path.join(out,'table-visual-metrics.json'),JSON.stringify(metrics,null,2))
  console.log('PASS',metrics.length,'real Chrome '+browser.version()+' table view/theme/viewport scenarios; no browser errors, outbound requests, drafts, or writes.')
}finally{
  try {await browser?.close()}finally{
    try {await guest?.close();await store?.close()}finally{
      try {await owner?.close()}finally{process.chdir(project);await rm(root,{recursive:true,force:true,maxRetries:3})}
    }
  }
}
