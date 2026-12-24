// Real pointer/keyboard tests inside the production sandbox. No user's file is opened.
import assert from 'node:assert/strict'
import {mkdir,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'

export async function verifyPopoverPlacement(page,editor,state,dir){
  const iframe=page.locator('iframe'), body=editor.locator('.vditor-wysiwyg > .vditor-reset')
  const panel=editor.locator('.vditor-wysiwyg > .vditor-panel--none').first()
  const results=[]
  if(dir)await mkdir(dir,{recursive:true})
  const title=panel=>panel.getAttribute('data-lmd-title')
  for(const [width,height,theme] of [[1100,700,'light'],[390,540,'dark'],[320,400,'light']]){
    await iframe.evaluate((e,[w,h])=>{e.style.width=w+'px';e.style.height=h+'px'},[width,height])
    const content=['# Anchor','Top line','> Quoted text','- A list item','1. Ordered item','- [ ] Task item','Last paragraph',...Array.from({length:15},(_,i)=>'Follower '+i)].join('\n\n')
    await state('wysiwyg',content+'\n\nScreen '+width)
    await page.evaluate(t=>window.postAppearance({theme:t,toolbar:'full'}),theme)
    assert.equal(await editor.locator('#guard').isVisible(),false)
    for(const [kind,where] of [
      ['paragraph','p:text-is("Top line")'],['quote','blockquote p'],
      ['list','ul:not(:has(input)) li'],['numbered','ol li'],['task','li.vditor-task'],
      ['last','p:text-is("Screen '+width+'")']
    ]){
      const target=body.locator(where).first()
      await target.click()
      await panel.locator('button[data-type=remove]').waitFor()
      const read=()=>target.evaluate(el=>{
        const host=document.querySelector('.vditor-wysiwyg > .vditor-panel--none')
        const panel=host.getBoundingClientRect(), area=el.closest('.vditor-reset').getBoundingClientRect()
        const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
        let n;const rects=[]
        while(n=walker.nextNode()){if(!n.textContent.trim())continue;const range=document.createRange();range.selectNodeContents(n);for(const r of range.getClientRects()){rects.push(r)}}
        const covered=rects.reduce((sum,r)=>sum+Math.max(0,Math.min(r.right,panel.right)-Math.max(r.left,panel.left))*Math.max(0,Math.min(r.bottom,panel.bottom)-Math.max(r.top,panel.top)),0)
        const box=r=>[r.x,r.y,r.width,r.height].map(v=>Math.round(v*10)/10)
        const buttons=[...host.querySelectorAll('button')].map(b=>{const r=b.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {action:b.getAttribute('data-type'),clickable:b.contains(hit),hit:hit?.id||hit?.closest('[id]')?.id||hit?.tagName}})
        const rail=document.getElementById('lmd-outline-rail'),rr=rail?.getBoundingClientRect()
        const railAccessible=!rr?.width||!rr.height||rail.contains(document.elementFromPoint(rr.left+rr.width/2,rr.top+rr.height/2))
        return {viewport:[innerWidth,innerHeight],panel:box(panel),text:rects.map(box),covered,fit:panel.top>=Math.max(area.top,0)-1&&panel.left>=-1&&panel.right<=innerWidth+1&&panel.bottom<=Math.min(area.bottom,innerHeight)+1,
          canClick:buttons.every(b=>b.clickable),railAccessible,buttons}
      })
      // The upstream changes the native contextual panel after its selection debounce.
      await target.evaluate(el=>new Promise(resolve=>setTimeout(resolve,250)))
      const geometry=await read();results.push({kind,width,theme,...geometry})
      if(dir && (kind==='list'||kind==='last'))await iframe.screenshot({path:resolve(dir,'block-action-'+kind+'-'+width+'.png')})
      assert.ok(geometry.covered<1 && geometry.fit && geometry.canClick&&geometry.railAccessible,kind+' '+JSON.stringify(geometry))
    }
    await body.evaluate(el=>el.scrollTop=0)
    {
      // A strip must not keep pointing at an offscreen selection.
      await panel.waitFor({state:'hidden'})
      await body.locator('p:text-is("Top line")').click()
      await panel.waitFor()
      assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type==='change')),false)
    }
    // Real pointer at a wrapped last line near the lower viewport edge;
    // check the caret and perform the action on a disposable document.
    const long='连续换行的段落内容 '.repeat(32)+'ENDPOINT'
    const adjacent=Array.from({length:18},(_,i)=>'- List '+i+' '+('long item '.repeat(8)).trimEnd()).join('\n')
    await state('wysiwyg',['# Edges',adjacent,long,'Immediate follower',...Array.from({length:16},(_,i)=>'Spacer '+i)].join('\n\n'))
    assert.equal(await editor.locator('#guard').isVisible(),false)
    const end=body.locator('p').filter({hasText:'ENDPOINT'})
    const point=await end.evaluate(async p=>{
      const t=p.lastChild, r=document.createRange();r.setStart(t,t.length-7);r.setEnd(t,t.length-1)
      const scroll=p.closest('.vditor-reset'),pane=scroll.getBoundingClientRect()
      scroll.scrollTop+=r.getBoundingClientRect().bottom-pane.bottom+8
      await new Promise(requestAnimationFrame)
      const b=r.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2,lower:pane.bottom-b.bottom}
    })
    assert.ok(Math.abs(point.lower-8)<5,JSON.stringify(point))
    const offset=await iframe.evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.x+e.clientLeft,y:r.y+e.clientTop}})
    await page.mouse.click(offset.x+point.x,offset.y+point.y)
    await panel.locator('button[data-type=down]').waitFor()
    const canEdit=await end.evaluate(p=>{
      const s=getSelection(),strip=p.closest('.vditor-wysiwyg').querySelector('.vditor-panel--none'),b=strip.getBoundingClientRect()
      if(!s.rangeCount||!p.contains(s.focusNode))return false
      const r=s.getRangeAt(0).getBoundingClientRect()
      return r.height>0 && (b.right<=r.left||b.left>=r.right||b.bottom<=r.top||b.top>=r.bottom)
    })
    assert.ok(canEdit,'wrapped paragraph caret at bottom remains unobstructed')
    await panel.locator('button[data-type=down]').click()
    assert.ok(await end.evaluate(p=>p.previousElementSibling?.textContent==='Immediate follower'),'one real click moves only selected paragraph')
  }
  // Test the visible anchor, not just the CSS declaration: keyboard-only
  // caret/selection, scroll-away/back and explicit dismissal in the iframe.
  await iframe.evaluate(e=>{e.style.width='1100px';e.style.height='540px'})
  const lead=Array.from({length:16},(_,i)=>'Before '+i).join('\n\n')
  const tail=Array.from({length:20},(_,i)=>'After '+i).join('\n\n')
  for(const tag of ['h1','h2','h3','h4','h5','h6','inline','math','mermaid','code','fold']){
    const ticks=String.fromCharCode(96),fence=ticks.repeat(3)
    const part=tag[0]==='h'?'#'.repeat(Number(tag[1]))+' Heading '+tag:tag==='inline'?'Text '+ticks+'inline'+ticks+' suffix':tag==='math'?'$$\nx+1\n$$':tag==='fold'?'- '+ticks+'lmd:toggle'+ticks+' Folded example\n  - Child':fence+(tag==='mermaid'?'mermaid\ngraph TD\n A --> B':'js\nconst one = 1;\nconst two = 2;')+'\n'+fence
    await state('wysiwyg',lead+'\n\n'+part+'\n\n'+tail)
    const target=body.locator(tag[0]==='h'?tag:tag==='inline'?'p > code':tag==='math'?'[data-type=math-block]':tag==='fold'?'li':'[data-type=code-block]').first()
    await target.evaluate(t=>t.scrollIntoView({block:'center'}))
    await target.click()
    await panel.waitFor()
    await page.waitForTimeout(250)
    const position=()=>panel.evaluate(p=>p.getBoundingClientRect().top)
    const t0=await position(),prev=await body.evaluate(e=>e.scrollTop)
    await body.evaluate(el=>el.scrollBy(0,24))
    await page.waitForTimeout(75)
    const t1=await position()
    assert.ok(Math.abs(t0-t1-24)<2,tag+' panel follows anchor while scrolling: '+[t0,t1])
    await body.evaluate(el=>el.scrollTo(0,el.scrollHeight));await panel.waitFor({state:'hidden'})
    await body.evaluate((el,v)=>el.scrollTop=v,prev);await panel.waitFor()
    if(tag==='h2'){
      await page.keyboard.press('Home');await page.keyboard.press('Shift+End')
      await page.waitForTimeout(150)
      assert.ok(await target.evaluate(t=>{
        const s=getSelection();if(!s || s.isCollapsed || !t.contains(s.focusNode))return false
        const a=s.getRangeAt(0).getBoundingClientRect(),b=t.closest('.vditor-wysiwyg').querySelector('.vditor-panel--none').getBoundingClientRect()
        return b.right<=a.left || b.left>=a.right || b.bottom<=a.top || b.top>=a.bottom
      }),'selected text remains unobstructed')
      await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'})
      await target.click();await panel.waitFor()
    }
    results.push({kind:'scroll-follow-'+tag,width:1100,panelBefore:t0,panelAfter:t1})
  }
  // With tabs and a wrapped full toolbar a short host viewport leaves
  // only 135 CSS px for the editor. Controls below the heading must still
  // scroll into view and remain usable without moving out of the editor.
  await iframe.evaluate(e=>{e.style.width='320px';e.style.height='135px'})
  await state('wysiwyg','# Short heading\n\nContent below')
  await page.evaluate(()=>window.postAppearance({toolbar:'full'}))
  {
    const heading=body.getByRole('heading',{name:'Short heading',exact:true})
    await heading.click()
    const field=panel.getByRole('textbox',{name:'标题锚点',exact:true})
    await field.waitFor()
    const geometry=()=>field.evaluate(e=>{
      const r=e.getBoundingClientRect(),host=e.closest('.vditor-panel--none')
      return {focused:e===document.activeElement, visible:e===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2),
        scroll:host.scrollTop,height:host.clientHeight,extent:host.scrollHeight}
    })
    const before=await geometry()
    assert.ok(before.extent>before.height)
    await panel.hover();await page.mouse.wheel(0,180)
    for(let attempt=0;attempt<20&&!(await geometry()).visible;attempt++)
      await page.waitForTimeout(35)
    const after=await geometry()
    assert.ok(after.visible&&after.scroll>0,JSON.stringify(after))
    await field.click();await page.keyboard.insertText('short-heading-anchor')
    assert.equal(await heading.getAttribute('data-id'),'short-heading-anchor')
    await page.keyboard.press('Escape')
    assert.ok(await body.evaluate(e=>e.contains(document.activeElement)))
    if(dir)await iframe.screenshot({path:resolve(dir,'heading-short-scroll-320.png')})
    results.push({kind:'short-heading-scroll',width:320,height:135,before,after})
  }
  await iframe.evaluate(e=>{e.style.width='390px';e.style.height='540px'})
  const ref='Referenced [label][src], footnote[^1].\n\n[src]: #a\n\n[^1]: A note'
  await state('wysiwyg',ref)
  const guard=editor.locator('#guard');if(await guard.isVisible())await guard.getByRole('button',{name:'允许转换'}).click()
  for(const [sel,expected,fields] of [['[data-type=link-ref]','引用链接',2],['[data-type=footnotes-ref]','脚注引用',1]]){
    const el=body.locator(sel).first();await el.click()
    // Clicking already activates the footnote; ArrowRight leaves it and closes the panel.
    if(sel!=='[data-type=footnotes-ref]') await page.keyboard.press('ArrowRight')
    await panel.locator('input').first().waitFor()
    await editor.locator('.vditor-panel--none[data-lmd-title="'+expected+'"]').waitFor()
    assert.equal(await title(panel),expected)
    assert.equal(await panel.locator('input').count(),fields)
    const visible=await panel.locator('input').evaluateAll(els=>els.every(el=>{
      const r=el.getBoundingClientRect();return r.width>24&&r.height>=24&&el===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
    }));assert.ok(visible)
    if(dir)await iframe.screenshot({path:resolve(dir,(fields===2?'reference-link':'footnote-reference')+'-390.png')})
  }
  // Real emoji completion, with the caret between two areas that cannot
  // individually fit a full eight-row list in the short viewport.
  for(const [width,height] of [[1100,700],[390,540],[320,350]]){
    await iframe.evaluate((e,[w,h])=>{e.style.width=w+'px';e.style.height=h+'px'},[width,height])
    await state('wysiwyg','Alpha\n\nDelta\n\nGamma\n\nOmega\n\nWork\n\nEnd '+width)
    await page.evaluate(()=>window.postAppearance({toolbar:'full'}))
    const active=body.locator('p').nth(3)
    await active.click();await page.keyboard.press('End');await page.keyboard.type(' :smi',{delay:35})
    const suggestion=editor.locator('.vditor-hint:not(.vditor-panel--arrow):has(>button[data-value])')
    await suggestion.waitFor()
    const measure=()=>suggestion.evaluate(e=>{
      const b=e.getBoundingClientRect(),p=document.querySelector('.vditor-wysiwyg > .vditor-reset').getBoundingClientRect()
      return {top:b.top,left:b.left,right:b.right,bottom:b.bottom,areaTop:p.top,areaBottom:p.bottom,w:innerWidth,h:innerHeight,visible:e.clientHeight,scroll:e.scrollHeight}
    })
    const m=await measure();assert.ok(m.left>=0&&m.right<=m.w+1&&m.top>=m.areaTop-1&&m.bottom<=m.areaBottom+1&&m.visible>=30,JSON.stringify(m))
    assert.equal(await suggestion.locator('button[data-value]').count(),8)
    if(dir)await iframe.screenshot({path:resolve(dir,'suggestions-'+width+'.png')})
    const last=suggestion.locator('button').last(), value=decodeURIComponent(await last.getAttribute('data-value')).trim()
    const scrollBefore=await body.evaluate(el=>el.scrollTop)
    await page.keyboard.press('ArrowUp') // first → last wraps
    const visibleLast=await last.evaluate(el=>{
      const r=el.getBoundingClientRect(),box=el.parentElement.getBoundingClientRect()
      return el.classList.contains('vditor-hint--current')&&r.top>=box.top-1&&r.bottom<=box.bottom+1
    });assert.ok(visibleLast,'highlighted final row is visible without a mouse')
    assert.equal(await body.evaluate(el=>el.scrollTop),scrollBefore,'only the suggestion list scrolls')
    if(width===320)await page.keyboard.press('Enter')
    else await last.click()
    await suggestion.waitFor({state:'hidden'})
    assert.ok((await active.textContent()).includes(value),'last suggestion remains selectable')
    results.push({kind:'emoji-completion',width,...m})
  }
  if(dir)await writeFile(resolve(dir,'editor-action-geometry.json'),JSON.stringify(results,null,2))
}
