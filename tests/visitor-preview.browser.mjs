// Exercise the command a user runs using the real guest document and settings UI.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root=fileURLToPath(new URL('../',import.meta.url))
const base=await realpath(os.tmpdir()),tmp=await mkdtemp(path.join(base,'LocalMD-preview-test-'))
let proc,browser,exited,trace='',url
try{
  // A private temp parent also makes cleanup observable without enumerating other processes' files.
  proc=spawn(process.execPath,['scripts/preview-visitor.mjs'],{
    cwd:root,windowsHide:true,env:{...process.env,TEMP:tmp,TMP:tmp,TMPDIR:tmp},stdio:['pipe','pipe','pipe']
  })
  exited=new Promise(resolve=>proc.once('exit',(code,signal)=>resolve({code,signal})))
  proc.stderr.on('data',s=>trace+=s.toString())
  url=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Preview did not start: '+trace)),30000)
    proc.stdout.setEncoding('utf8').on('data',s=>{
      trace+=s;const match=trace.match(/http:\/\/127\.0\.0\.1:\d+\//)
      if(match){clearTimeout(timer);resolve(match[0])}
    })
    proc.on('error',e=>{clearTimeout(timer);reject(e)})
    exited.then(()=>{clearTimeout(timer);reject(Error('Preview exited: '+trace))})
  })
  const catalog=await (await fetch(url+'api/visitor/catalog')).json()
  assert.deepEqual(catalog.docs.map(x=>x.path).sort(),['示例/快速入门.md','示例/排班表.md'])
  const d=catalog.docs.find(x=>x.path.endsWith('排班表.md'))
  assert.equal((await fetch(url+'api/visitor/docs/'+d.id,{method:'POST'})).status,405)
  assert.equal((await fetch(url+'api/owner')).status,404)
  browser=await chromium.launch({...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'})
  const errors=[];page.on('pageerror',e=>errors.push(e.message))
  await page.goto(url)
  const nav=page.getByRole('navigation',{name:'已共享文档'}),search=page.getByRole('searchbox',{name:'搜索共享文档'})
  await nav.locator('a[data-doc-id]').first().waitFor()
  assert.equal(await nav.locator('a[data-doc-id]').count(),2)
  await search.fill('排班');await search.press('Enter')
  await page.frameLocator('iframe[title="Markdown 阅读器"]').getByRole('heading',{name:'本周排班'}).waitFor()
  assert.equal(await page.getByRole('button',{name:/保存文档|接管编辑|所见即所得/}).count(),0)
  assert.equal(await page.getByRole('button',{name:/更多格式|收起/}).count(),0)
  assert.equal(await page.frameLocator('iframe[title="Markdown 阅读器"]').locator('.vditor-toolbar:visible,.lmd-more-tools:visible,.lmd-heading-expand:visible').count(),0)
  const settings=page.getByRole('button',{name:'阅读设置',exact:true})
  await settings.click();await page.getByRole('dialog').waitFor();await page.keyboard.press('Escape')
  assert.deepEqual(errors,[])
  proc.stdin.end('\n')
  const outcome=await Promise.race([exited,new Promise((_,rej)=>setTimeout(()=>rej(Error('Preview did not stop')),8000).unref())])
  assert.deepEqual(outcome,{code:0,signal:null})
  assert.deepEqual(await readdir(tmp),[])
  await assert.rejects(()=>fetch(url+'api/visitor/catalog'))
  console.log('PASS: Chrome '+browser.version()+' @ 1440×900, loopback-only listener, two synthetic documents, scoped catalog, search + reader, settings, read-only API, no editor, no page errors. Listener closed and temp files removed.')
}finally{
  await browser?.close()
  if(proc&&proc.exitCode===null&&proc.signalCode===null){
    if(!proc.stdin.destroyed)proc.stdin.end('\n')
    await Promise.race([exited,new Promise(r=>setTimeout(r,2500).unref())])
    if(proc.exitCode===null&&proc.signalCode===null){proc.kill();await exited}
  }
  if(path.dirname(tmp)===base&&path.basename(tmp).startsWith('LocalMD-preview-test-'))await rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100})
}
