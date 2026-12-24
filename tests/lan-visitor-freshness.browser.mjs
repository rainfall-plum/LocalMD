// Isolated browser coverage of the visitor's validator, live revocation, and recovery.
// Run after npm run build: node tests/lan-visitor-freshness.browser.mjs [built web directory]
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { chromium } from 'playwright'

const web = resolve(process.argv[2] || 'dist/web')
const a = { id:'1'.repeat(32), rootId:'夹具', path:'资料/第一篇.md', title:'第一篇' }
const b = { id:'2'.repeat(32), rootId:'夹具', path:'资料/第二篇.md', title:'第二篇' }
const bodies = new Map([[a.id,{etag:'"a1"',text:'# 版本一\n\n合成文档\n\n[阅读第二篇](第二篇.md#target-end)\n\n[未共享文档](私有.md)'}],[b.id,{etag:'"b1"',text:'# 其他文档\n\n'+Array.from({length:24},(_,n)=>'合成正文 '+n+' 的内容。').join('\n\n')+'\n\n## Target End\n\n目标末章'}]])
let visible = [a,b]
let docFailure = 0
let catalogFailure = 0
let delayA = false
let releaseA
const catalogRoute = '/api/visitor/catalog'
const bodyRoute = id => '/api/visitor/docs/' + id
const calls = []
const types = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}
const server = createServer(async(req,res) => {
  try {
    const p = new URL(req.url, 'http://localhost').pathname
    res.setHeader('Cache-Control','no-store')
    const validator = req.headers['if-none-match']
    let response = 200
    function send(body, etag) {
      if (etag && validator === etag) response = 304
      calls.push({ route:p, method:req.method, validator, response })
      res.statusCode = response
      if (etag) res.setHeader('ETag', etag)
      res.setHeader('Content-Type', 'application/json')
      res.end(response === 304 ? undefined : JSON.stringify(body))
    }
    if (p === catalogRoute) {
      if (catalogFailure) { response = catalogFailure; return send({}) }
      return send({roots:[{id:a.rootId}],docs:visible}, '"catalog-' + visible.map(d=>d.id[0]).join('') + '"')
    }
    if (p.startsWith(bodyRoute(''))) {
      const id = p.split('/').at(-1)
      if (docFailure) { response = docFailure; return send({}) }
      const row = visible.find(d => d.id === id)
      const item = bodies.get(id)
      if (!row || !item) { response = 404; return send({}) }
      if (delayA && id === a.id) await new Promise(r => {releaseA = r})
      return send({...row,text:item.text}, item.etag)
    }
    const asset = p === '/' ? 'visitor.html' : p.slice(1)
    if (!/^(visitor\.html|editor\.html|favicon\.svg|assets\/[\w.-]+)$/.test(asset)) { res.writeHead(404).end(); return }
    const data = await readFile(resolve(web,asset))
    res.writeHead(200,{'Content-Type':types[extname(asset)]}).end(data)
  } catch { res.writeHead(500).end() }
})
let browser, checks=0
function check(condition, message) { assert.ok(condition, message); checks++ }
try {
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  browser = await chromium.launch({
    ...(process.env.LOCALMD_BROWSER_EXECUTABLE ? {executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE} : {channel:process.env.BROWSER_CHANNEL || 'chrome'}),
    headless:true
  })
  const address = 'http://127.0.0.1:' + server.address().port
  const page = await browser.newPage({viewport:{width:1440,height:900}})
  const reader = page.locator('iframe[title="Markdown 阅读器"]')
  const frame = page.frameLocator('iframe[title="Markdown 阅读器"]')
  const title = value => frame.locator('.vditor-preview').getByRole('heading',{name:value})
  const waitCall = async (where,limit=7500) => {
    const start = Date.now()
    while(Date.now()-start < limit) {
      const call = calls.find(where)
      if (call) return call
      await new Promise(r=>setTimeout(r,40))
    }
    throw new Error('未收到预期的文档请求')
  }
  const last = route => calls.filter(x=>x.route===route).at(-1)
  const focus = async () => {
    // Focus recency guard merges near-simultaneous events.
    await page.waitForTimeout(550)
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  }
  const noReader = async () => { await reader.waitFor({state:'detached',timeout:6000}); return reader.count().then(n=>n===0) }

  await page.goto(address+'/?doc='+a.id)
  await title('版本一').waitFor()
  check(last(bodyRoute(a.id)).validator===undefined,'first document GET is unconditional')
  check(last(catalogRoute).validator===undefined,'first catalog GET is unconditional')
  // Relative links use only the published catalog and the normal document GET.
  await frame.getByRole('link',{name:'阅读第二篇',exact:true}).click()
  await title('其他文档').waitFor()
  check(new URL(page.url()).searchParams.get('doc')===b.id,'relative Markdown link opens the exact shared document')
  const targetHeading=title('Target End')
  await page.waitForFunction(()=>document.querySelector('iframe[title="Markdown 阅读器"]')?.getAttribute('aria-busy')==='false')
  await targetHeading.waitFor()
  for(let i=0;i<80;i++){const box=await targetHeading.boundingBox();if(box&&box.y>=0&&box.y<900)break;await page.waitForTimeout(50)}
  const targetBox=await targetHeading.boundingBox()
  check(!!targetBox&&targetBox.y>=0&&targetBox.y<900,'cross-document heading fragment is revealed')
  await page.goBack()
  await title('版本一').waitFor()
  check(new URL(page.url()).searchParams.get('doc')===a.id,'browser Back returns to the original shared document')
  await frame.getByRole('link',{name:'未共享文档',exact:true}).click()
  await page.getByText('链接对应的文档不可访问。',{exact:true}).waitFor()
  check(new URL(page.url()).searchParams.get('doc')===a.id,'unpublished link shows a generic notice without navigation')
  await reader.evaluate(el=>el.setAttribute('data-stability-marker','kept'))
  await waitCall(c=>c.route===catalogRoute && c.response===304 && c.validator==='"catalog-12"')
  await waitCall(c=>c.route===bodyRoute(a.id) && c.response===304 && c.validator==='"a1"')
  check(await reader.getAttribute('data-stability-marker')==='kept','304 does not remount the reader')
  check(await title('版本一').isVisible(),'304 preserves the existing document')

  bodies.set(a.id,{etag:'"a2"',text:'# 磁盘更新后'})
  const editStarted=Date.now()
  await focus()
  await title('磁盘更新后').waitFor({timeout:6000})
  check(Date.now()-editStarted<4000,'foreground refresh does not wait for the full polling interval')
  const edited = last(bodyRoute(a.id))
  check(edited.response===200 && edited.validator==='"a1"','changed document with old validator returns a new body')
  check(last(catalogRoute).response===304,'body edits do not invalidate the catalog')

  // Model the time between a file being removed and its directory watcher dropping the row.
  bodies.delete(a.id)
  await focus()
  await page.getByRole('heading',{name:'文档未共享或已移除'}).waitFor({timeout:6000})
  check(await noReader(),'404 unloads the active reader while its old row is in the catalog')
  check(last(bodyRoute(a.id)).validator==='"a2"','404 wins over an old validator')
  check(new URL(page.url()).searchParams.get('doc')===a.id,'deleted document URL is not silently switched')
  bodies.set(a.id,{etag:'"a3"',text:'# 重新创建后'})
  await focus()
  await title('重新创建后').waitFor({timeout:6000})
  check(last(bodyRoute(a.id)).validator===undefined,'file recreation is loaded without a stale 304')

  docFailure = 503
  await focus()
  await page.getByRole('heading',{name:'暂时无法读取此文档'}).waitFor({timeout:6000})
  check(await noReader(),'transient load loss hides stale content without calling it a deletion')
  docFailure = 0
  await focus()
  await title('重新创建后').waitFor({timeout:6000})
  check(last(bodyRoute(a.id)).validator===undefined,'transient recovery fetches a fresh body')

  // A delayed response from the former document must not affect the replacement,
  // and validators are never taken from the previously open document.
  delayA = true
  await focus()
  for(let i=0; !releaseA && i<80; i++) await page.waitForTimeout(50)
  assert.equal(typeof releaseA,'function')
  await page.getByRole('link',{name:'第二篇.md'}).click()
  await title('其他文档').waitFor()
  check(last(bodyRoute(b.id)).validator===undefined,'new active document uses its own validator')
  delayA = false; releaseA()
  await page.waitForTimeout(150)
  check(await title('其他文档').isVisible(),'late reply from prior selection does not replace the active document')

  visible = [a]
  await focus()
  await page.getByRole('heading',{name:'文档未共享或已移除'}).waitFor({timeout:6000})
  check(await noReader(),'catalog membership withdrawal removes the active reader')
  check(!(await page.getByRole('link',{name:'第二篇.md'}).count()),'catalog membership withdrawal removes the row and search result')
  visible = [a,b]
  await focus()
  await title('其他文档').waitFor({timeout:6000})
  check(last(bodyRoute(b.id)).validator===undefined,'restored publication loads a fresh body')
  catalogFailure = 403
  await focus()
  await page.getByRole('heading',{name:'无法访问共享服务'}).waitFor({timeout:6000})
  check(await noReader(),'sharing disabled resets the catalog and reader')
  catalogFailure = 0
  await focus()
  await title('其他文档').waitFor({timeout:6000})
  check(last(catalogRoute).validator===undefined,'catalog recovery never reuses a denied validator')
  check(calls.every(x=>x.method==='GET'),'all refreshes are read-only')
  console.log('LAN visitor browser freshness: '+checks+' checks passed')
} finally {
  releaseA?.()
  await browser?.close()
  await new Promise(r=>server.close(r))
}
