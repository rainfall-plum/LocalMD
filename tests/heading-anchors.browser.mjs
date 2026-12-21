// Actual built editor in an opaque iframe, with a synthetic MessagePort host.
// node tests/heading-anchors.browser.mjs; optional LOCALMD_EDITOR_OUT_DIR and LOCALMD_ANCHOR_EVIDENCE
import assert from 'node:assert/strict'
import {readFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'

const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680', evidence=process.env.LOCALMD_ANCHOR_EVIDENCE
if(evidence)await mkdir(evidence,{recursive:true})
const spacer=Array.from({length:19},(_,i)=>'段落 '+i+'，测试只滚动当前内容，不改变 Markdown 原文。').join('\n\n')
const md=['# 手写目录','[跳到混排标题](#%E9%85%8D%E7%BD%AE-node-%E4%B8%8E-api-2)','[跳到重复标题](#重复-1)','[找不到的标题](#不存在)','[折叠内的标题](#内部标题)','[外部链接](https://example.invalid/)',
  '[Explicit title](#QA_Anchor)','[Explicit fold](#inside%20fold)',
  spacer,'## 配置 **Node** 与 `API` 2！ {#QA_Anchor}',spacer,'### 重复',spacer,'#### 重复',spacer,'- `lmd:toggle` 外层内容\n\n  ##### 内部标题 {inside fold}\n\n  折叠内的说明',spacer,'###### 完毕'].join('\n\n')+'\n'
const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true}), errors=[]
let checks=0
try{
  const page=await browser.newPage({viewport:{width:1366,height:768}})
  page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',async route=>{
    const url=route.request().url()
    if(url===origin+'/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'})
    if(url===origin+'/editor.html')return route.fulfill({contentType:'text/html;charset=utf-8',body:html})
    errors.push('unexpected network: '+url);return route.abort()
  })
  await page.goto(origin)
  const frame=page.frameLocator('iframe')
  async function mount(mode,reading=false,viewOnly=false){
    await page.evaluate(({mode,reading,viewOnly,md})=>{
      document.querySelector('iframe')?.remove()
      window.anchorTest?.port.close()
      const iframe=document.createElement('iframe')
      iframe.setAttribute('sandbox','allow-scripts');iframe.style.cssText='width:100%;height:90vh;border:0';iframe.src='/editor.html'
      const {port1,port2}=new MessageChannel(),events=[];window.anchorTest={events,port:port1}
      port1.onmessage=({data})=>{events.push(data);if(data.type==='hello'){
        port1.postMessage({type:'appearance',reading,theme:'light',toolbar:reading?'hidden':'compact'})
        port1.postMessage({type:'state',mode,value:md,readOnly:viewOnly})
      }}
      iframe.onload=()=>iframe.contentWindow.postMessage({type:'connect',challenge:'anchors'},'*',[port2])
      document.body.append(iframe)
    },{mode,reading,viewOnly,md})
    await page.waitForFunction(()=>window.anchorTest.events.some(v=>v.type==='ready'))
    const pane=frame.locator(reading||mode==='sv'?'.vditor-preview > .vditor-reset':mode==='ir'?'.vditor-ir > .vditor-reset':'.vditor-wysiwyg > .vditor-reset')
    await pane.locator('h6').waitFor({state:'attached'})
    return pane
  }
  async function inView(locator){return locator.evaluate(el=>{
    const b=el.getBoundingClientRect(),top=el.closest('.vditor-content').getBoundingClientRect().top
    return b.height>0&&b.top>=top-1&&b.bottom<=innerHeight+1
  })}
  async function activate(pane,mode,label,mods){
    // The label may be the anchor element itself.
    const item=mode==='ir'?pane.locator('.vditor-ir__link').filter({hasText:label}):pane.getByRole('link',{name:label,exact:true})
    await item.click({modifiers:mods})
  }
  const results=[]
  for(const [mode,reading,viewOnly,sub] of [['wysiwyg',false,false,'wysiwyg'],['ir',false,false,'ir'],['sv',false,false,'split-preview'],['wysiwyg',true,false,'owner-reader'],['sv',true,true,'visitor-reader']]){
    const pane=await mount(mode,reading,viewOnly),kind=reading?'preview':mode, modifiers=reading||mode==='sv'?[]:['Control']
    const target=pane.locator('h2')
    if(!reading && mode!=='sv'){
      await activate(pane,kind,'跳到混排标题',[])
      assert.equal(await inView(target),false,sub+' normal editing click must not navigate');checks++
      await page.keyboard.down('Control');await pane.locator(kind==='ir'?'.vditor-ir__link':'a[href]').first().hover()
      assert.equal(await frame.locator('html').evaluate(el=>el.classList.contains('lmd-anchor-intent')),true);checks++;await page.keyboard.up('Control')
      assert.equal(await frame.locator('html').evaluate(el=>el.classList.contains('lmd-anchor-intent')),false);checks++
    }
    await activate(pane,kind,'跳到混排标题',modifiers)
    assert.ok(await inView(target),sub+' mixed title appears below toolbar');checks++
    await activate(pane,kind,'跳到重复标题',modifiers)
    assert.ok(await inView(pane.locator('h4')),sub+' -1 selects second duplicate');checks++
    assert.ok(!(await inView(pane.locator('h3'))),sub+' did not scroll to first duplicate');checks++
    await activate(pane,kind,'找不到的标题',modifiers)
    assert.ok(await frame.getByRole('status').filter({hasText:'未找到对应标题'}).isVisible());checks++
    await pane.locator('h5').evaluate(h=>h.scrollIntoView({block:'center'}))
    const fold=frame.getByRole('button',{name:'折叠：外层内容',exact:true});await fold.click()
    await pane.locator('h5').waitFor({state:'hidden'})
    await activate(pane,kind,'折叠内的标题',modifiers);assert.ok(await inView(pane.locator('h5')),sub+' reveals target inside fold');checks++
    await activate(pane,kind,'Explicit title',modifiers)
    assert.ok(await inView(target),sub+' authored ID is prioritized and case-normalized');checks++
    await activate(pane,kind,'Explicit fold',modifiers)
    assert.ok(await inView(pane.locator('h5')),sub+' encoded ID reaches folded heading');checks++
    if(mode==='sv'&&!reading){
      const source=frame.locator('textarea.vditor-sv')
      // Click line 3 of the actual textarea using its rendered line height and
      // padding, without setting a selection artificially. No source mutation.
      const point=await source.evaluate(el=>{
        el.scrollTop=0
        const style=getComputedStyle(el)
        return {x:parseFloat(style.paddingLeft)+18,y:parseFloat(style.paddingTop)+2.5*parseFloat(style.lineHeight)}
      })
      await source.click({position:point,modifiers:['Control']})
      assert.ok(await inView(target),'source modifier-click scrolls preview to matching heading');checks++
      assert.equal(await source.inputValue(),md,'split source preserved');checks++
    }
    if(evidence)await page.screenshot({path:resolve(evidence,'anchor-'+sub+'.png'),animations:'disabled'})
    const events=await page.evaluate(()=>window.anchorTest.events.filter(e=>['save','change','failed','error'].includes(e.type)))
    assert.deepEqual(events,[],sub+' no writes or renderer errors');checks++
    assert.equal(page.url(),origin+'/');assert.equal(page.frames().length,2);checks+=2
    results.push(sub)
  }
  assert.deepEqual(errors,[]);console.log(JSON.stringify({result:'pass',checks,modes:results}))
}finally{await browser.close()}
