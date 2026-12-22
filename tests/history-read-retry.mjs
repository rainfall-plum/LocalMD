/** Exercise failures using the real modal, real document history and native keyboard.
 * Only explicit transient GET failures (and their timing) are simulated. */
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'

export async function verifyHistoryReadRetry({ page, file, history, dialog, snap }) {
  const matcher = /\/api\/docs\/[^/]+\/history(?:\/[^/]+)?$/
  const listResponse = page.waitForResponse(r => r.url().endsWith('/history'))
  await history.click()
  const listURL = (await listResponse).url()
  const snapshot = () => page.evaluate(async url => {
    const get = async u => { const r = await fetch(u); if (!r.ok) throw Error('snapshot HTTP ' + r.status); return r.json() }
    const list = await get(url)
    const texts = []
    for (const { version } of list) texts.push((await get(url + '/' + encodeURIComponent(version))).text)
    return { list, texts }
  }, listURL)
  const original = await readFile(file), mtime = (await stat(file, { bigint:true })).mtimeNs
  const before = await snapshot()
  assert.ok(before.list.length >= 2 && before.texts[0] !== before.texts[1])
  const close = async () => { await page.keyboard.press('Escape'); await dialog.waitFor({ state:'hidden' }) }
  await close()
  const requests = [], held = new Map(), gates = new Set()
  const observe = r => requests.push([r.method(), r.url()])
  const count = url => requests.filter(([m,u]) => m === 'GET' && u === url).length
  const routeRead = async route => {
    const url = route.request().url(), item = held.get(url)
    if (!item) return route.continue()
    held.delete(url)
    await item.gate.promise
    if (!item.error) return route.continue()
    await route.fulfill({ status:503, json:{ message:item.error } })
  }
  // Return a release function, so assertions can inspect the loading phase.
  async function hold(url, trigger, error) {
    assert.ok(!held.has(url))
    const gate = Promise.withResolvers()
    held.set(url, { gate,error }); gates.add(gate)
    const sent = page.waitForRequest(r => r.url() === url && r.method() === 'GET')
    await trigger(); await sent
    return async () => {
      const response = page.waitForResponse(r => r.url() === url && r.status() === (error ? 503 : 200))
      gate.resolve(); gates.delete(gate); return response
    }
  }
  const marker = '历史只读请求暂时失败'
  const retry = dialog.getByRole('button',{ name:'重试',exact:true })
  const retryGeometry = () => retry.evaluate(el => {
    const b = el.getBoundingClientRect(), d = el.closest('dialog').getBoundingClientRect()
    const hit = document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)
    return b.width >= 36 && b.height >= 36 && b.x >= d.x && b.y >= d.y && b.right <= d.right &&
      b.bottom <= Math.min(innerHeight,d.bottom) && el.contains(hit)
  })
  const heading = dialog.getByRole('heading',{ name:'版本历史',exact:true })
  const rows = dialog.getByRole('group',{ name:'版本列表' }).getByRole('button')
  const alert = dialog.getByRole('alert'), diff = dialog.locator('.diff pre')
  const restore = dialog.getByRole('button',{ name:'恢复此版本',exact:true })
  const isFocused = locator => locator.evaluate(el => el === document.activeElement)
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  const tabTo = async loc => {
    for (let i = 0; i < 16 && !await isFocused(loc); i++) await page.keyboard.press('Tab')
    assert.ok(await isFocused(loc))
  }
  page.on('request',observe)
  await page.route(matcher,routeRead)
  try {
    let finish = await hold(listURL, () => history.click(), marker)
    await finish(); await retry.waitFor()
    assert.equal(await rows.count(),0); assert.equal(await restore.count(),0)
    assert.ok(await retryGeometry(),'list retry is fully visible and receives pointer input')
    await snap('history-list-read-retry')
    await tabTo(retry)
    finish = await hold(listURL, () => page.keyboard.press('Enter'), marker)
    assert.ok(await isFocused(heading),'pending list retry parks on the non-actionable heading')
    const listCount = count(listURL)
    await page.keyboard.press('Enter'); await settle()
    assert.equal(count(listURL),listCount)
    await finish(); await retry.waitFor(); assert.ok(await isFocused(retry))
    finish = await hold(listURL, () => page.keyboard.press('Enter'), marker)
    await page.keyboard.press('Tab')
    const movedTo = await page.locator(':focus').elementHandle()
    assert.ok(await movedTo.evaluate(el=>el !== document.body && el.tagName === 'BUTTON'))
    await finish(); await retry.waitFor()
    assert.ok(await movedTo.evaluate(el=>el === document.activeElement),'manual focus is not reclaimed')
    finish = await hold(listURL, () => retry.click())
    assert.equal((await finish()).status(),200); await diff.waitFor()
    assert.ok(await isFocused(heading)); assert.ok(await restore.isEnabled())
    const A = rows.nth(1), B = rows.first()
    const url = i => listURL + '/' + encodeURIComponent(before.list[i].version)
    finish = await hold(url(1), () => A.click(), marker)
    await finish(); await retry.waitFor()
    assert.ok(await isFocused(A)); assert.ok(await restore.isDisabled()); assert.equal(await diff.count(),0)
    assert.ok(await retryGeometry(),'detail retry is fully visible and receives pointer input')
    await snap('history-version-read-retry')
    // The selected row is an alternate retry only while its last read failed.
    finish = await hold(url(1), () => page.keyboard.press('Enter'), marker)
    const attempts = count(url(1))
    await page.keyboard.press('Enter'); await settle(); assert.equal(count(url(1)),attempts)
    await finish(); await retry.waitFor()
    await tabTo(retry)
    finish = await hold(url(1), () => page.keyboard.press('Enter'), marker)
    assert.ok(await isFocused(A)); assert.ok(await restore.isDisabled())
    await finish(); await retry.waitFor(); assert.ok(await isFocused(retry))
    finish = await hold(url(1), () => page.keyboard.press('Enter'))
    assert.equal((await (await finish()).json()).text,before.texts[1])
    await diff.waitFor(); assert.ok(await restore.isEnabled()); assert.ok(await isFocused(A))
    const readCount = count(url(1)); await A.click(); await settle(); assert.equal(count(url(1)),readCount)
    await (await hold(url(0), () => B.click()))()
    await diff.waitFor()
    const bText = await diff.textContent()
    finish = await hold(url(1), () => A.click(), marker)
    await (await hold(url(0), () => B.click()))()
    await diff.waitFor(); await finish(); await settle()
    assert.equal(await alert.count(),0); assert.equal(await diff.textContent(),bText); assert.ok(await isFocused(B))
    finish = await hold(url(1), () => A.click(), marker)
    await close(); assert.ok(await isFocused(history))
    await history.click(); await diff.waitFor(); await finish(); await settle()
    assert.equal(await alert.count(),0); assert.equal(await diff.textContent(),bText)
    await close()
    finish = await hold(listURL, () => history.click(), marker)
    await close(); await history.click(); await diff.waitFor(); await finish(); await settle()
    assert.equal(await alert.count(),0); assert.equal(await diff.textContent(),bText)
    await close(); assert.ok(await isFocused(history))
    assert.deepEqual(await snapshot(),before)
    assert.deepEqual(await readFile(file),original)
    assert.equal((await stat(file,{bigint:true})).mtimeNs,mtime)
    assert.deepEqual(requests.filter(([m,u])=>['PUT','POST','DELETE','PATCH'].includes(m) && /\/(content|history|drafts)\b/.test(new URL(u).pathname)),[])
    console.log('History list and selected version: held 503s, same-row and explicit retries, real 200, focus, close/reopen and stale responses verified; original and every saved history entry unchanged.')
  } finally {
    for (const g of gates) g.resolve()
    page.off('request',observe)
    await page.unroute(matcher,routeRead)
  }
}
