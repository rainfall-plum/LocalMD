/** Per-image GET failures are injected; successful reads, blob lifetimes, actual
 * previews, post-close navigation and the on-disk fixtures are genuine. */
import assert from 'node:assert/strict'
import path from 'node:path'
import { readFile, readdir, stat } from 'node:fs/promises'

export async function checkGalleryRetry({ page, gallery, notes, imageDir, file, other, A, B, bytes }) {
  const dialog = page.locator('dialog[open]'), btn = name => dialog.getByRole('button',{ name,exact:true })
  const retry = btn('重试读取 ' + A), card = dialog.locator('article').filter({ has:page.getByText(A,{exact:true}) })
  const thumb = label => btn('预览 ' + label)
  const active = loc => loc.evaluate(el=>el===document.activeElement)
  const settle = () => page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
  const close = async () => { await page.keyboard.press('Escape'); await dialog.waitFor({state:'hidden'}) }
  const openFile = async name => {
    await page.keyboard.press('Control+k')
    await page.getByRole('combobox',{name:'搜索文件'}).fill(name)
    await page.getByRole('option').filter({hasText:name}).click()
    await page.waitForFunction(title=>document.title===title,name.slice(0,-3))
    await page.frameLocator('iframe').locator('.vditor-wysiwyg img[alt="海湾"][src^="blob:"]').evaluate(img=>img.decode())
  }
  async function files() {
    const get = async p => [p,(await stat(p,{bigint:true})).mtimeNs,await readFile(p)]
    const originals = await Promise.all([A,B,file,other].map(n=>get(path.join(notes,n))))
    const archive = []
    for (const d of (await readdir(imageDir)).sort()) for (const f of (await readdir(path.join(imageDir,d))).sort())
      archive.push(await get(path.join(imageDir,d,f)))
    assert.ok(archive.length)
    return {originals,archive}
  }
  const before = await files(), writes = [], reads = []
  const matches = u => /\/api\/docs\/[^/]+\/images$/.test(u.pathname) && u.searchParams.has('path')
  const key = req => {const u=new URL(req.url()); return req.method()==='GET' && matches(u) ? u.searchParams.get('path') : undefined}
  const watch = req => {
    if (key(req)) reads.push(key(req))
    if (['POST','PUT','DELETE','PATCH'].includes(req.method()) && /\/(content|images|history|drafts)\b/.test(new URL(req.url()).pathname)) writes.push(req.method())
  }
  let plan
  const gates = []
  const intercept = async route => {
    const item=plan
    if (!item || key(route.request())!==A) return route.continue()
    plan=undefined; await item.gate.promise
    if (item.error) return route.fulfill({status:503,json:{message:item.error}})
    return route.continue()
  }
  async function hold(action, error) {
    assert.ok(!plan)
    const gate=Promise.withResolvers();gates.push(gate);plan={gate,error}
    const started=page.waitForRequest(r=>key(r)===A)
    await action();const request=await started
    return async () => {
      const done=page.waitForResponse(r=>r.request()===request)
      gate.resolve();const res=await done
      assert.equal(res.status(),error?503:200)
      if(!error)assert.deepEqual(await res.body(),bytes)
    }
  }
  const backgroundReadCount = () => reads.filter(n=>n===B).length
  await page.evaluate(()=>{
    const make=URL.createObjectURL,drop=URL.revokeObjectURL,created=[],revoked=[]
    URL.createObjectURL=blob=>{const u=make.call(URL,blob);created.push(u);return u}
    URL.revokeObjectURL=u=>{revoked.push(u);return drop.call(URL,u)}
    window.__galleryUrls={created,revoked,end:()=>{URL.createObjectURL=make;URL.revokeObjectURL=drop}}
  })
  const urls=()=>page.evaluate(()=>({created:[...window.__galleryUrls.created],revoked:[...window.__galleryUrls.revoked]}))
  const marker='合成故障：单图读取暂时不可用'
  await page.route(matches,intercept);page.on('request',watch)
  try {
    await (await hold(gallery,marker))();await retry.waitFor()
    const good=thumb(B).locator('img'), goodSrc=await good.getAttribute('src'), bCount=backgroundReadCount()
    assert.equal(bCount,1)
    assert.equal(await thumb(A).count(),0)
    // Use native Tab to reach retry; Enter while pending cannot start another read.
    for(let i=0;i<18&&!await active(retry);i++)await page.keyboard.press('Tab')
    assert.ok(await active(retry))
    let finish=await hold(()=>page.keyboard.press('Enter'),marker)
    assert.ok(await active(card));assert.ok(await retry.isDisabled())
    const aCount=reads.filter(n=>n===A).length
    await page.keyboard.press('Enter')
    const r=await retry.boundingBox();await page.mouse.click(r.x+r.width/2,r.y+r.height/2)
    await settle();assert.equal(reads.filter(n=>n===A).length,aCount)
    await finish();await card.getByText(marker,{exact:true}).waitFor()
    assert.ok(await active(retry),'failed again: keyboard focus returns to Retry')
    finish=await hold(()=>page.keyboard.press('Enter'),marker)
    await page.keyboard.press('Tab')
    const moved=await page.locator(':focus').elementHandle()
    assert.ok(await moved.evaluate(el=>el!==document.body&&el.tagName==='BUTTON'))
    await finish();await card.getByText(marker,{exact:true}).waitFor()
    assert.ok(await moved.evaluate(el=>el===document.activeElement),'do not steal manually moved focus')
    finish=await hold(()=>retry.click())
    await finish();await thumb(A).waitFor();assert.ok(await active(thumb(A)))
    assert.deepEqual(await thumb(A).locator('img').evaluate(async el=>{await el.decode();return [el.naturalWidth,el.naturalHeight]}),[640,320])
    assert.equal(await retry.count(),0);assert.equal(await good.getAttribute('src'),goodSrc);assert.equal(backgroundReadCount(),bCount)
    await page.keyboard.press('Enter');await dialog.getByRole('region',{name:'图片内容'}).waitFor()
    await page.keyboard.press('Escape');assert.ok(await active(thumb(A)))
    const goodA=await thumb(A).locator('img').getAttribute('src')
    await close()
    let life=await urls()
    for(const src of [goodA,goodSrc])assert.equal(life.revoked.filter(u=>u===src).length,1)
    await (await hold(gallery,marker))();await retry.waitFor()
    finish=await hold(()=>retry.click()) // Wait for a genuine 200 from the previous document.
    await close();await openFile(other);await gallery();await thumb(A).waitFor();await thumb(B).waitFor()
    const otherSrc=await thumb(A).locator('img').getAttribute('src')
    life=await urls();await finish();await settle()
    assert.deepEqual(await urls(),life,'late old success did not allocate a hidden object URL')
    assert.equal(await thumb(A).locator('img').getAttribute('src'),otherSrc)
    assert.equal(await retry.count(),0);await close()
    assert.ok((await urls()).revoked.includes(otherSrc))
    await openFile(file)
    assert.deepEqual(await files(),before);assert.deepEqual(writes,[])
  } finally {
    for(const g of gates)g.resolve()
    page.off('request',watch);await page.unroute(matches,intercept)
    await page.evaluate(()=>{window.__galleryUrls.end();delete window.__galleryUrls})
  }
}
