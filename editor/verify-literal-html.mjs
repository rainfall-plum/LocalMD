import assert from 'node:assert/strict'

// A raw HTML block has no separate rendered output in LocalMD. Cover the
// real Vditor source/preview switch without evaluating layout from CSS alone.
export async function verifyLiteralHtml(page,frame,state) {
  const errors=[], onError=e=>errors.push(e.message)
  page.on('pageerror',onError)
  const host=page.locator('iframe'), originalWidth=await host.evaluate(e=>e.style.width)
  const root=frame.locator('.vditor-wysiwyg > .vditor-reset')
  const block=root.locator('[data-type="html-block"]').first()
  const source=block.locator(':scope > pre:first-child > code')
  const preview=block.locator(':scope > .vditor-wysiwyg__preview')
  function geometry(el) {
    const r=el.getBoundingClientRect(), before=el.previousElementSibling.getBoundingClientRect(), after=el.nextElementSibling.getBoundingClientRect()
    const surfaces=Array.from(el.children).filter(child=>child.getBoundingClientRect().height>0)
    const current=surfaces[0]?.querySelector('code')||surfaces[0]
    return [r.height,r.top-before.bottom,after.top-r.bottom,surfaces.length,current?.clientWidth,current?.scrollWidth]
  }
  try {
    for(const width of [1100,390]){
      await host.evaluate((el,w)=>{el.style.width=w+'px'},width)
      for(const body of ['<div><button type="button">literal markup</button></div>', '<div>\n  '+ 'same-long-line-'.repeat(30) +'\n</div>']){
        const note='Before\n\n'+body+'\n\nAfter\n'
        await state('wysiwyg',note)
        assert.equal(await frame.locator('#guard').isVisible(),false)
        await preview.waitFor()
        assert.equal(await preview.textContent(),body)
        assert.equal(await preview.locator('div,button').count(),0,'raw tags stay literal')
        const before=await block.evaluate(geometry)
        await preview.click({position:{x:14,y:12}}); await source.waitFor()
        assert.equal(await preview.isVisible(),false,'editable HTML must not repeat the literal preview')
        const active=await block.evaluate(geometry)
        assert.equal(active[3],1)
        active.forEach((n,i)=>assert.ok(Math.abs(n-before[i])<=1,'raw HTML bounds changed: '+JSON.stringify({before,active})))
        await source.click({position:{x:14,y:12}}); await page.keyboard.press('Escape'); await preview.waitFor()
        assert.deepEqual(await block.evaluate(geometry),before)
        assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type==='change')),false)
      }
    }
    const original='Before\n\n<div>word</div>\n\nAfter\n'
    await state('wysiwyg',original);await preview.click();await source.click();await page.keyboard.press('Home')
    for(let i=0;i<'<div>'.length;i++)await page.keyboard.press('ArrowRight')
    await page.keyboard.insertText('1')
    await state('sv')
    assert.equal(await frame.locator('textarea.vditor-sv').inputValue(),original.replace('word','1word'))
    assert.deepEqual(errors,[],'entering the literal preview must not interrupt the Vditor click handler')
  } finally {page.off('pageerror',onError);await host.evaluate((el,v)=>{el.style.width=v},originalWidth)}
}
