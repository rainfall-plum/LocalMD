// Large real-tree acceptance. Every generated Markdown is substantial, not a stub.
// After npm run build: node tests/stress-catalog.browser.mjs (optional LOCALMD_STAGED_ROOT).
import assert from 'node:assert/strict'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {mkdir, mkdtemp, rename, rm, writeFile, appendFile, utimes, statfs} from 'node:fs/promises'
import {once} from 'node:events'
import {setTimeout as pause} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const project=process.cwd(), staging=process.env.LOCALMD_STAGED_ROOT
const box=await mkdtemp(path.join(os.tmpdir(),'LocalMD-catalog-scale-'))
const roots=new Map([['工作',path.join(box,'项目')],['资料',path.join(box,'参考')],['归档',path.join(box,'归档')]])
const docs=new Map(),records=[],report={initial:{},durationsMs:{},observations:{}}
const blocks=Array.from({length:150},(_,i)=>
  '## 第 '+(i+1)+' 节 设计与记录\n\n这一节包含多级目录、中文内容和维护说明。当前段落仅用于离线测试，确保在大型文档集合中仍能定位归属。\n\n'+
  '- 检查项目 A：对齐样本的数据与状态。\n- 检查项目 B：保留项目上下文以及原文内容。\n\n'+
  '| 项目 | 预期 |\n| --- | --- |\n| sample-'+(i+1)+' | ready |\n').join('\n')
const now=()=>performance.now(), rounded=n=>Math.round(n)
const recent='首页'; let browser,service,page
function entry(root,rel){
  const key=root+'/'+rel
  return {root,rel,key,file:path.join(roots.get(root),...rel.split('/'))}
}
async function add(e){
  const text='# '+e.key+'\n\n'+blocks+'\nEND '+e.key+'\n'
  await writeFile(e.file,text); e.bytes=Buffer.byteLength(text);docs.set(e.key,e)
}
async function batches(items,fn,n=24){for(let i=0;i<items.length;i+=n)await Promise.all(items.slice(i,i+n).map(fn))}
async function until(label,fn,ms=20000){
  const t=now()
  while(now()-t<ms){if(await fn()){report.durationsMs[label]=rounded(now()-t);return}await pause(150)}
  throw new Error('Timed out: '+label)
}
const cfg=loadConfig('localmd.example.yaml')
const cat=async()=>{const r=await page.request.get(service.origin+'/api/catalog');assert.ok(r.ok());return r.json()}
const count=()=>page.locator('.section-heading .count').textContent()
async function settle(label,expected=docs){
  await until(label,async()=>{
    const catalog=await cat()
    if(catalog.docs.length!==expected.size||await count()!==String(expected.size))return false
    const ids=new Set()
    for(let i=0;i<catalog.docs.length;i++){
      const d=catalog.docs[i],e=expected.get(d.rootId+'/'+d.path)
      if(!e||d.size!==e.bytes||ids.has(d.docId))return false
      assert.equal(d.access,d.rootId==='资料'?'read':'edit');ids.add(d.docId)
      if(i)assert.ok(BigInt(catalog.docs[i-1].mtimeNs)>=BigInt(d.mtimeNs),'recent must be newest first')
    }
    return true
  })
}
try{
  const disk=await statfs(box);assert.ok(disk.bavail*disk.bsize>350*1024*1024,'requires 350 MiB free scratch space')
  for(const [root,base] of [...roots].slice(0,2)){
    await mkdir(base)
    for(let branch=0;branch<20;branch++){
      const prefix='团队 '+String(branch).padStart(2,'0')+'/年度/项目/研发/方案/数据/记录/归档/专题'
      await mkdir(path.join(base,...prefix.split('/')),{recursive:true})
      for(let j=0;j<30;j++)records.push(entry(root,prefix+'/'+(j===0?'同名.md':(j===1&&root==='资料'&&branch===19)?'同名.md.bak.md':'资料 '+String(j).padStart(2,'0')+(j%3===0?'.MARKDOWN':'.md'))))
    }
  }
  const home=entry('工作',recent+'.md');records.push(home)
  const created=now();await batches(records,add)
  report.durationsMs.generate=rounded(now()-created)
  const min=Math.min(...records.map(e=>e.bytes));assert.ok(min>40000)
  report.initial={files:docs.size,totalBytes:records.reduce((n,e)=>n+e.bytes,0),minBytes:min,maxBytes:Math.max(...records.map(e=>e.bytes)),depth:9}
  // Non-Markdown and configured excluded folders are outside the catalog.
  const first=records[0]
  await mkdir(path.join(roots.get('工作'),'node_modules'))
  await writeFile(path.join(roots.get('工作'),'node_modules','忽略.md'),'# 忽略')
  await writeFile(first.file+'.txt','TXT')
  await utimes(home.file,new Date(),new Date(Date.now()+5000))
  cfg.roots=[...roots].map(([id,path])=>({id,path,access:id==='资料'?'read':'edit'}))
  Object.assign(cfg.storage,{stateDir:path.join(box,'state'),imageDir:path.join(box,'images')})
  Object.assign(cfg.scan,{settleMs:200,reconcileSeconds:5})
  const socket=net.createServer().listen(0,'127.0.0.1');await once(socket,'listening')
  const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));cfg.server.port=port
  if(staging)process.chdir(path.resolve(staging))
  const t=now();service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'});report.durationsMs.startAndScan=rounded(now()-t)
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const ctx=await browser.newContext({viewport:{width:1440,height:900}})
  const errors=[],external=[],updates=[]
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
  page=await ctx.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message))
  page.on('response',r=>{if(new URL(r.url()).pathname==='/api/catalog'&&r.ok())updates.push(now())})
  const pageStart=now();await page.goto(service.ticket())
  const current=page.locator('.breadcrumb [aria-current=page]'), frame=page.frameLocator('iframe.lmd-editor')
  await current.filter({hasText:home.rel}).waitFor()
  await frame.getByRole('heading',{name:home.key,exact:true}).first().waitFor()
  report.durationsMs.firstLargeDocument=rounded(now()-pageStart)
  await settle('initialCatalogAndUI')
  assert.equal((await cat()).roots.find(r=>r.id==='归档').online,false)
  assert.equal((await cat()).docs[0].path,home.rel)
  const tree=page.locator('aside > .tree-body')
  assert.equal(await tree.locator('.file-row').count(),0,'new session starts collapsed')
  await page.getByRole('button',{name:'展开目录',exact:true}).click()
  const renderedRows=await tree.locator('.tree-row').count();assert.ok(renderedRows<100)
  report.observations.renderedTreeRows=renderedRows
  await page.getByRole('button',{name:'折叠目录',exact:true}).click()
  assert.equal(await tree.locator('.root-row').count(),3)
  assert.equal(await tree.locator('.file-row').count(),0)
  assert.equal(await tree.locator('.root-row').filter({hasText:'归档'}).getByText('离线').isVisible(),true)
  await page.getByRole('button',{name:'展开目录',exact:true}).click()
  const search=page.getByRole('combobox',{name:'搜索文件'}),total=page.locator('.search-heading [aria-live]')
  const openSearch=async(query,expected)=>{await page.keyboard.press('Control+k');await search.fill(query);await total.filter({hasText:new RegExp('^'+expected+' 个$')}).waitFor()}
  const chosen=records.find(x=>x.root==='资料'&&x.rel.startsWith('团队 19/')&&x.rel.endsWith('同名.md'))
  const searching=now();await openSearch('同名.md',41);await openSearch(chosen.key,1)
  report.durationsMs.keyboardSearch=rounded(now()-searching)
  await search.press('Enter');await frame.getByRole('heading',{name:chosen.key,exact:true}).first().waitFor()
  await frame.getByText('END '+chosen.key,{exact:true}).first().waitFor({state:'attached'})
  assert.ok(await page.locator('.breadcrumb').getAttribute('title')===chosen.key)
  const changeGroup=records.filter(x=>x.root==='工作'&&x!==home)
  const mutated=now()
  await batches(changeGroup.slice(0,35),async e=>{const addition='\n外部追加 🧪\n';await appendFile(e.file,addition);e.bytes+=Buffer.byteLength(addition)})
  await batches(changeGroup.slice(40,65),async e=>{const rel=e.rel.replace(/[^/]+$/,'重命名 '+path.basename(e.rel));const target=entry(e.root,rel);await rename(e.file,target.file);target.bytes=e.bytes;docs.delete(e.key);docs.set(target.key,target)})
  await batches(changeGroup.slice(70,90),async e=>{await rm(e.file);docs.delete(e.key)})
  const extra=Array.from({length:30},(_,i)=>entry('工作','批量资料/今日/新增 '+String(i).padStart(2,'0')+'.md'))
  await mkdir(path.dirname(extra[0].file),{recursive:true});await batches(extra,add)
  await settle('bulkConvergence');report.durationsMs.bulkIncludingWrites=rounded(now()-mutated)
  assert.equal(await page.locator('.breadcrumb').getAttribute('title'),chosen.key,'new arrivals must not steal the active document')
  const newest=extra[0];await utimes(newest.file,new Date(),new Date(Date.now()+10000))
  await until('recentReorder',async()=>(await cat()).docs[0].path===newest.rel&&(await page.locator('.recent-items .file-row').first().getAttribute('title')).startsWith(newest.key+' ·'))
  const returned=entry('归档','归来.md');await mkdir(roots.get('归档'));await add(returned);await settle('offlineRootAppears')
  const moved=path.join(box,'暂时移出的资料库');await rename(roots.get('资料'),moved)
  await settle('readonlyRootOffline',new Map([...docs].filter(([,e])=>e.root!=='资料')))
  assert.equal((await cat()).roots.find(r=>r.id==='资料').online,false)
  await page.locator('.banner.warn').filter({hasText:'文件已移除或暂时不可访问'}).waitFor()
  await rename(moved,roots.get('资料'));await settle('readonlyRootRestored')
  await page.frameLocator('iframe.lmd-editor').locator('.localmd-access-tools').filter({hasText:'当前文档只读'}).waitFor()
  await page.setViewportSize({width:390,height:844})
  await page.getByRole('button',{name:'展开侧栏',exact:true}).click()
  await openSearch(newest.key,1);await search.press('Enter');await current.filter({hasText:path.basename(newest.rel)}).waitFor()
  assert.equal(await page.locator('main').getAttribute('inert'),null)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await frame.getByRole('heading',{name:newest.key,exact:true}).first().waitFor()
  // Windows users paste both a relative Explorer path and a full native pathname.
  // Search must not confuse identical names in separate roots.
  await openSearch(chosen.key.replaceAll('/','\\'),1);await search.press('Enter')
  await until('nativePathSearch',async()=>await page.locator('.breadcrumb').getAttribute('title')===chosen.key)
  await openSearch(chosen.file,1);assert.equal(await page.getByRole('option',{selected:true}).locator('small').textContent(),chosen.key)
  await openSearch('"'+chosen.file+'"',1)
  await openSearch(roots.get('资料'),600)
  await search.press('Escape')
  assert.deepEqual(errors,[]);assert.deepEqual(external,[])
  report.observations.catalogReloads=updates.length;report.observations.finalFiles=docs.size
  console.log(JSON.stringify(report,null,2))
}finally{
  await browser?.close();await service?.close();process.chdir(project)
  assert.equal(path.dirname(path.resolve(box)),path.resolve(os.tmpdir()))
  assert.ok(path.basename(box).startsWith('LocalMD-catalog-scale-'))
  await rm(box,{recursive:true,force:true,maxRetries:6,retryDelay:200})
}
