// Visual tooltip integration tests against the real Opaque iframe bundle.
import assert from 'node:assert/strict'
import {mkdir,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'

export async function measureActionTip(tip,anchor) {
  const box=await anchor.evaluate(el=>{
    const r=el.getBoundingClientRect()
    const panel=el.closest('.vditor-panel--none')
    const p=panel?.getBoundingClientRect()
    return {x:r.x,y:r.y,w:r.width,h:r.height,label:el.getAttribute('aria-label'),key:el.dataset.lmdShortcut??'',
      panel:p&&{left:p.left,right:p.right,top:p.top,bottom:p.bottom}}
  })
  const m=await tip.evaluate(e=>{
    const box=r=>({x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom})
    const r=e.getBoundingClientRect(),s=getComputedStyle(e),span=e.querySelector('span'),kbd=e.querySelector('kbd')
    const lines=[]
    for(const el of [span,kbd])if(el.getClientRects().length){
      const range=new Range();range.selectNodeContents(el)
      lines.push(...[...range.getClientRects()].map(box))
    }
    const nonblocking=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)!==e
    return {...box(r),vw:innerWidth,vh:innerHeight,side:e.dataset.side,label:span.textContent,key:kbd.hidden?'':kbd.textContent,
      parent:e.parentElement.tagName,pointer:s.pointerEvents,foreground:s.color,background:s.backgroundColor,nonblocking,lines}
  })
  assert.equal(m.label,box.label)
  assert.equal(m.key,box.key)
  assert.ok(m.x>=6.5&&m.y>=6.5&&m.right<=m.vw-6.5&&m.bottom<=m.vh-6.5&&m.w>0&&m.h>0,JSON.stringify(m))
  assert.ok(m.side==='above'?m.bottom<=box.y:m.y>=box.y+box.h,JSON.stringify({box,m}))
  assert.equal(m.parent,'BODY','isolated layer is not an overflow-clipped panel descendant')
  assert.equal(m.pointer,'none')
  assert.ok(m.nonblocking,'tip does not consume clicks')
  assert.ok(m.lines.length>=1&&m.lines.every(r=>r.x>=m.x-1&&r.right<=m.right+1&&r.y>=m.y-1&&r.bottom<=m.bottom+1),JSON.stringify(m))
  const colors=value=>value.match(/[0-9.]+/g).slice(0,3).map(Number)
  const lum=rgb=>rgb.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0)
  const l=[m.foreground,m.background].map(s=>lum(colors(s))).sort((a,b)=>b-a)
  assert.ok((l[0]+.05)/(l[1]+.05)>=4.5,'label contrast')
  return {anchor:box,tip:m}
}
const fence=String.fromCharCode(96).repeat(3)
const tab='| 名称 | 值 |\n| --- | --- |\n| 甲行 | 10 |\n| 乙行 | 20 |\n| 丙行 | 30 |'
const marker='标题全名检验 '+('长标题中的词语 '.repeat(10))+'段尾'
const fixture=['# Top','A paragraph','# A heading',tab,
  'A [link](#top "details") with text.',fence+'javascript\nconst value = 2;\n'+fence,
  '![a mock image](../images/local.png)','## '+marker,...Array.from({length:16},(_,i)=>'Tail '+i)].join('\n\n')
export async function verifyActionTooltips(page,editor,state,dir){
  const iframe=page.locator('iframe'), tip=editor.locator('#lmd-action-tooltip')
  const panel=editor.locator('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]:visible')
  const body=editor.locator('.vditor-wysiwyg > .vditor-reset')
  const results=[]
  if(dir)await mkdir(dir,{recursive:true})
  const sample=async(anchor,id)=>{
    await anchor.hover()
    const name=await anchor.getAttribute('aria-label')
    // A replaced Vditor strip can briefly retain the previous context.
    await tip.getByText(name,{exact:true}).waitFor()
    const m=await measureActionTip(tip,anchor)
    results.push({id,...m})
    if(dir&&/table-header|table-data|toolbar-edge|short-table/.test(id))
      await iframe.screenshot({path:resolve(dir,id+'.png'),animations:'disabled'})
    return m
  }
  // All property families still share one layer, even when the toolbar wraps.
  for(const [width,height,theme] of [[1100,700,'light'],[390,530,'dark'],[320,360,'light']]){
    await iframe.evaluate((e,[w,h])=>{e.style.width=w+'px';e.style.height=h+'px'},[width,height])
    await state('wysiwyg',fixture)
    await page.evaluate(t=>window.postAppearance({theme:t,toolbar:'full',outlineOpen:false}),theme)
    const suffix='-'+width+'-'+theme
    const toolbar=action=>editor.locator('.vditor-toolbar__item > [data-type="'+action+'"]')
    for(const action of ['undo','headings','bold',...(width>500?['line']:[])]){
      const m=await sample(toolbar(action),'toolbar-'+(action==='undo'?'edge':action)+suffix)
      assert.equal(m.tip.side,'below','toolbar tips avoid the iframe top')
    }
    const noShortcut=await sample(toolbar('upload'),'toolbar-no-shortcut'+suffix)
    assert.equal(noShortcut.tip.key,'')
    assert.equal(noShortcut.tip.lines.length,1,'a command without shortcut reserves one line only')
    assert.equal(await tip.locator('kbd').isVisible(),false)
    // A tooltip in a heading dropdown is redundant and must not obstruct it.
    await toolbar('headings').click()
    await editor.getByRole('menu',{name:'标题级别'}).waitFor()
    await tip.waitFor({state:'hidden'})
    await page.keyboard.press('Escape')
    await editor.getByRole('menu',{name:'标题级别'}).waitFor({state:'hidden'})

    for(const [id,selector,title] of [
      ['paragraph','p:text-is("A paragraph")',null],['heading','h1:text-is("A heading")','标题属性'],
      ['table-header','th:text-is("名称")','表格设置'],['table-data','td:text-is("乙行")','表格设置'],
      ['link','a[href="#top"]','链接属性'],['code','.vditor-wysiwyg__preview code.language-javascript','代码块设置'],
      ['image','img[src^="blob:"]','图片属性'],
    ]) {
      // Restart from the same document for each context so a previous pane
      // cannot obscure the next click or leave pointer focus on a stale button.
      await state('wysiwyg',fixture+'\n\nContext '+id)
      const target=body.locator(selector).first()
      await target.click()
      if(id==='link'&&!await panel.isVisible())await page.keyboard.press('ArrowRight')
      if(title)await editor.getByRole('group',{name:title,exact:true}).waitFor()
      const button=panel.locator('button[data-type=up]')
      const control=['link','image'].includes(id)?panel.locator('button[data-type=remove]'):button
      await control.waitFor()
      if(id.startsWith('table')){
        const expected=id==='table-header'?'上移表格':'上移当前行'
        await panel.getByRole('button',{name:expected,exact:true}).waitFor()
        assert.equal(await control.getAttribute('aria-label'),expected)
      }
      const m=await sample(control,id+suffix)
      if(id.startsWith('table')){
        assert.equal(m.tip.key,'Ctrl+Shift+U')
        const p=m.anchor.panel
        assert.ok(p&&(m.tip.y<p.top||m.tip.bottom>p.bottom||m.tip.x<p.left||m.tip.right>p.right),
          'tip crosses panel boundary without clipping: '+JSON.stringify(m))
      }
      if(id==='heading'){
        const label=panel.locator('span[data-lmd-field="标题锚点"]')
        await label.getByRole('textbox',{name:'标题锚点'}).waitFor()
        assert.equal(await label.evaluate(e=>getComputedStyle(e,'::before').content),'"标题锚点"')
      }
      await page.keyboard.press('Escape')
      await tip.waitFor({state:'hidden'})
    }
    // Give native Tab navigation a known starting point outside the sandbox.
    // Don't inherit modality/focus from the preceding property-panel checks.
    const beforeFrame=await iframe.evaluateHandle(frame=>{
      const start=document.createElement('button')
      start.type='button'
      start.textContent='Keyboard entry for tooltip test'
      start.style.cssText='position:fixed;left:-10000px;top:0'
      frame.before(start)
      start.focus({preventScroll:true})
      return start
    })
    try {
      await toolbar('undo').hover()
      const bold=toolbar('bold')
      let focused=false
      for(let i=0;i<24&&!focused;i++){
        await page.keyboard.press('Tab')
        focused=await bold.evaluate(el=>el===document.activeElement&&el.matches(':focus-visible'))
      }
      assert.ok(focused,'native Tab reaches the bold action with visible keyboard focus'+suffix)
      const name=await bold.getAttribute('aria-label')
      await tip.getByText(name,{exact:true}).waitFor()
      assert.equal((await measureActionTip(tip,bold)).tip.label,name)
      await page.keyboard.press('Escape')
      await tip.waitFor({state:'hidden'})
      assert.equal(await bold.evaluate(e=>document.activeElement===e),true)
    } finally {
      await beforeFrame.evaluate(el=>el.remove())
      await beforeFrame.dispose()
    }
    assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type==='change')),false)
  }
  // The outline is a separate custom tooltip. It must remain whole outside
  // the scrolling titles, and action-tip dismissal must not interfere.
  await iframe.evaluate(e=>{e.style.width='390px';e.style.height='540px'})
  await state('wysiwyg',fixture)
  await page.evaluate(()=>window.postAppearance({theme:'dark',toolbar:'full',outlineOpen:true}))
  const row=editor.locator('#lmd-outline nav > button').filter({hasText:'标题全名检验'})
  await row.hover()
  const outlineTip=editor.locator('#lmd-outline-title')
  await outlineTip.waitFor()
  assert.equal(await outlineTip.textContent(),marker)
  assert.ok(await outlineTip.evaluate(e=>{
    const r=e.getBoundingClientRect();return e.parentElement===document.body&&r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight
  }))
  await page.keyboard.press('Escape')
  await outlineTip.waitFor({state:'hidden'})
  await editor.locator('#lmd-outline').waitFor({state:'hidden'})

  // Ctrl+hover is inline navigation feedback, not the action tooltip.
  const link=body.locator('a[href="#top"]')
  await link.hover()
  await page.keyboard.down('Control')
  try {
    await editor.locator('html.lmd-anchor-intent').waitFor({state:'attached'})
    assert.equal(await link.evaluate(e=>getComputedStyle(e).cursor),'pointer')
    assert.equal(await tip.isVisible(),false)
  } finally {await page.keyboard.up('Control')}
  await editor.locator('html.lmd-anchor-intent').waitFor({state:'detached'})

  // Verify that a constrained table property form still scrolls independently
  // after moving the tooltip out of its stacking/clipping context.
  await iframe.evaluate(e=>{e.style.width='320px';e.style.height='270px'})
  await state('wysiwyg','# Top\n\n'+tab+'\n\n'+Array.from({length:12},(_,i)=>'Tail '+i).join('\n\n'))
  await page.evaluate(()=>window.postAppearance({theme:'light',toolbar:'full',outlineOpen:false}))
  const header=body.locator('th').first()
  await header.click()
  await panel.getByRole('button',{name:'上移表格',exact:true}).waitFor()
  await sample(panel.getByRole('button',{name:'上移表格',exact:true}),'short-table-320')
  const room=await panel.evaluate(e=>({client:e.clientHeight,extent:e.scrollHeight}))
  const count=panel.getByRole('spinbutton',{name:'列数'})
  await count.scrollIntoViewIfNeeded()
  await count.click()
  assert.ok(await count.evaluate(e=>e===document.activeElement))
  if(room.extent>room.client)assert.ok(await panel.evaluate(e=>e.scrollTop>0),'scrolling reaches the column count in a short panel')
  await tip.waitFor({state:'hidden'})
  if(dir)await writeFile(resolve(dir,'action-tooltip-geometry.json'),JSON.stringify(results,null,2))
}
