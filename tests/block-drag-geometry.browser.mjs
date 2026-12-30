// Local fixture host; gestures, drag, clipboard, undo and redo run through
// native Chromium and the production, opaque sandboxed editor iframe.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680',initial='Alpha\n\nBravo\n\nCharlie',errors=[]
const browser=await chromium.launch({...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
try{
  const page=await browser.newPage({viewport:{width:1230,height:780}});page.setDefaultTimeout(6000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{const url=route.request().url();if(url===origin+'/')return route.fulfill({contentType:'text/html',body:'<textarea aria-label="Clipboard witness"></textarea>'});if(url===origin+'/editor.html')return route.fulfill({contentType:'text/html;charset=utf-8',body:html});return route.abort()})
  await page.goto(origin);const frame=page.frameLocator('iframe'),send=data=>page.evaluate(x=>window.fixture.port.postMessage(x),data)
  const value=()=>page.evaluate(()=>window.fixture.latest)
  async function match(wanted){await page.waitForFunction(str=>window.fixture.latest===str,wanted,{timeout:4500})}
  async function mount(mode,md=initial){
    await page.evaluate(({mode,md})=>{
      window.fixture?.port.close();document.querySelector('iframe')?.remove()
      const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts');el.style.cssText='width:98vw;height:86vh;border:none'
      const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,events:[],latest:md}
      port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='hello'){
        port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
        port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:md,history:{domain:'qa-block-'+mode,seq:1,editable:true,requestFloor:0}})
      }if(data.type==='change')f.latest=data.value}
      el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'blocks'},'*',[port2]);document.body.append(el)
    },{mode,md})
    await page.waitForFunction(()=>window.fixture.events.includes('ready'))
  }
  // No dragTo shortcut: begin inside the text, physically traverse the
  // last few pixels of the text-to-grip seam, then drop into blank space.
  const grip=frame.getByRole('button',{name:'选择或拖动此块'})
  for(const width of [1230,430,320])for(const mode of ['wysiwyg','ir']){
    await page.setViewportSize({width,height:780})
    await mount(mode);await send({type:'blockOptions',enabled:true})
    const pane=frame.locator('.vditor-'+mode+' > .vditor-reset:visible')
    const p=pane.locator(':scope > p'),rect=n=>p.nth(n).boundingBox()
    async function approach(n){
      const r=await rect(n);assert.ok(r)
      await page.mouse.move(r.x+35,r.y+11)
      await grip.waitFor({state:'visible'})
      const g=await grip.boundingBox();assert.ok(g)
      const Y=g.y+g.height/2
      await page.mouse.move(r.x+3,Y)
      // Includes exact center of the old 2px dead zone at r.x-1.
      for(let x=r.x+2;x>=g.x+g.width/2;x-=1){
        await page.mouse.move(x,Y)
        assert.ok(await grip.isVisible(),mode+' '+width+': handle disappeared crossing text gutter')
      }
      return {x:g.x+g.width/2,y:Y}
    }
    async function drag(n,x,y){
      const g=await approach(n)
      await page.mouse.move(g.x,g.y);await page.mouse.down()
      await page.mouse.move(g.x+8,g.y+2,{steps:5})
      await page.mouse.move(x,y,{steps:14});await page.mouse.move(x+1,y)
      await page.mouse.up()
    }
    let b=await rect(1),c=await rect(2)
    assert.ok(c.y>b.y+b.height,'fixture requires an actual inter-block gap')
    await drag(0,b.x+30,(b.y+b.height+c.y)/2);await match('Bravo\n\nAlpha\n\nCharlie')
    let first=await rect(0);await drag(2,first.x+25,first.y-2);await match('Charlie\n\nBravo\n\nAlpha')
    let last=await rect(2);await drag(0,last.x+25,last.y+last.height+2);await match('Bravo\n\nAlpha\n\nCharlie')
    await page.keyboard.press('Control+z');await match('Charlie\n\nBravo\n\nAlpha')
    // A drag outside the editing surface must abandon the move.
    const bar=await frame.locator('.vditor-toolbar').boundingBox()
    await drag(0,bar.x+10,bar.y+8)
    assert.equal(await value(),'Charlie\n\nBravo\n\nAlpha')
    // Walk out of the *end* of a multi-line block and back up its gutter.
    const long='Wrapped words '.repeat(38).trim()
    await mount(mode,[long,...Array.from({length:40},(_,i)=>'Row '+i)].join('\n\n'))
    await send({type:'blockOptions',enabled:true})
    await frame.getByRole('button',{name:'块操作',exact:true}).waitFor({state:'visible'})
    const multi=await rect(0);assert.ok(multi.height>40)
    const base=multi.y+multi.height-6
    await page.mouse.move(multi.x+25,base);await grip.waitFor({state:'visible'})
    await page.mouse.move(multi.x-1,base,{steps:8});assert.ok(await grip.isVisible())
    let g=await grip.boundingBox()
    await page.mouse.move(g.x+g.width/2,base,{steps:10})
    await page.mouse.move(g.x+g.width/2,g.y+g.height/2,{steps:24})
    assert.ok(await grip.isVisible())
    // A stationary pointer should reacquire the row after a real wheel scroll.
    await page.mouse.move(multi.x+25,multi.y+12)
    await page.mouse.wheel(0,180)
    for(let n=0;n<30&&(await rect(0)).y>=multi.y-10;n++)await page.evaluate(()=>new Promise(requestAnimationFrame))
    assert.ok((await rect(0)).y<multi.y-10,'editor scrolled')
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.ok(await grip.isVisible(),'stationary hover after wheel scroll')
    // The top edge of a scrolled very long paragraph can be behind a
    // wrapped toolbar. The floating handle and drop marker must be clipped
    // to the actual editor viewport, not a fixed offset in the iframe.
    const veryLong='really long paragraph text '.repeat(180).trim(),longDocument=veryLong+'\n\nTail'
    await mount(mode,longDocument);await send({type:'blockOptions',enabled:true})
    await frame.getByRole('button',{name:'块操作',exact:true}).waitFor({state:'visible'})
    const initialRect=await rect(0),toolbar=await frame.locator('.vditor-toolbar').boundingBox()
    await page.mouse.move(initialRect.x+25,initialRect.y+40);await grip.waitFor({state:'visible'})
    await page.mouse.wheel(0,480)
    for(let n=0;n<60&&(await rect(0)).y>=initialRect.y-100;n++)await page.evaluate(()=>new Promise(requestAnimationFrame))
    const viewport=await pane.boundingBox(),scrolled=await rect(0)
    assert.ok(scrolled.y<viewport.y,'long block starts above visible editable area')
    await page.mouse.move(scrolled.x+25,viewport.y+35);await grip.waitFor({state:'visible'})
    const clamped=await grip.boundingBox()
    assert.ok(clamped.y>=viewport.y-0.5&&clamped.y>=toolbar.y+toolbar.height-0.5,'grip overlays toolbar after scroll')
    // No-op drag to the invisible leading edge of this same block:
    // marker must not be painted outside the editing surface.
    await page.mouse.move(clamped.x+clamped.width/2,clamped.y+clamped.height/2,{steps:18})
    await page.mouse.down();await page.mouse.move(clamped.x+clamped.width/2+8,clamped.y+clamped.height/2+2,{steps:5})
    await page.mouse.move(scrolled.x+40,viewport.y+50,{steps:18});await page.mouse.move(scrolled.x+41,viewport.y+50)
    assert.equal(await frame.locator('.lmd-block-drop').isVisible(),false,'off-screen insertion line should not cover chrome')
    await page.mouse.up();assert.equal(await value(),longDocument)
    console.log('PASS',mode,width,'continuous gutter, paragraph margins, first/last, undo, toolbar rejection, scroll clipping')
  }
  await page.setViewportSize({width:1230,height:780})
  for(const mode of ['wysiwyg','ir']){
    const pane=frame.locator('.vditor-'+mode+' > .vditor-reset:visible'),roots=pane.locator(':scope > *')
    async function load(raw){await mount(mode,raw);await send({type:'blockOptions',enabled:true});await frame.getByRole('button',{name:'块操作',exact:true}).waitFor()}
    async function drag(a,b){
      const r=await a.boundingBox(),d=await b.boundingBox();assert.ok(r&&d)
      await page.mouse.move(r.x+28,r.y+5);await grip.waitFor({state:'visible'});const g=await grip.boundingBox()
      await page.mouse.move(g.x+g.width/2,g.y+g.height/2,{steps:12});await page.mouse.down()
      await page.mouse.move(g.x+g.width/2+8,g.y+g.height/2+2,{steps:5});await page.mouse.move(d.x+30,d.y+3,{steps:14});await page.mouse.move(d.x+31,d.y+3);await page.mouse.up()
    }
    for(const heading of ['##     X','## X ####','## X\n\n\nPrimer','## Y']){
      const raw=[heading,'One','## Y','Two','Three'].join('\n\n');await load(raw)
      const n=await roots.count()
      const first=heading==='## Y'?raw:'## Y\n\n'+[heading,'One','Two','Three'].join('\n\n')
      await drag(roots.nth(n-3),roots.first());await match(first)
      const second=first.replace('Two\n\nThree','Three\n\nTwo')
      await drag(roots.nth(n-1),roots.nth(n-2));await match(second)
      await page.keyboard.press('Control+z');await match(first)
      if(first!==raw){await page.keyboard.press('Control+z');await match(raw)}
      console.log('PASS',mode,'heading recovery, independent drag, exact undo',heading)
    }
    const listCases=[
      ['1. Alpha\n1. Bravo\n1. Charlie',':scope > ol > li',2,0,'1. Charlie\n1. Alpha\n1. Bravo'],
      ['5. Alpha\n5. Bravo\n5. Charlie',':scope > ol > li',2,0,'5. Charlie\n5. Alpha\n5. Bravo'],
      ['9. Alpha\n   - Child A\n10. Bravo\n    - Child B',':scope > ol > li',1,0,'9. Bravo\n   - Child B\n10. Alpha\n    - Child A'],
      ['1. Alpha\n2. Bravo\n3. Charlie',':scope > ol > li',2,0,'1. Charlie\n2. Alpha\n3. Bravo'],
      ['- Alpha\n  - Child\n- Bravo\n- Charlie',':scope > ul > li',2,0,'- Charlie\n- Alpha\n  - Child\n- Bravo'],
      ['- Parent\n  - Alpha\n    - Child\n  - Bravo\n- Tail',':scope > ul > li > ul > li',1,0,'- Parent\n  - Bravo\n  - Alpha\n    - Child\n- Tail'],
      ['1. Parent\n   1. Alpha <!-- localmd:ol:a -->\n   2. Bravo\n2. Tail',':scope > ol > li > ol > li',1,0,'1. Parent\n   1. Bravo <!-- localmd:ol:a -->\n   2. Alpha\n2. Tail']
    ]
    for(const [raw,sel,from,to,want] of listCases){
      await load(raw);const rows=pane.locator(sel);await drag(rows.nth(from),rows.nth(to));await match(want)
      await page.keyboard.press('Control+z');await match(raw);await page.keyboard.press('Control+y');await match(want)
      console.log('PASS',mode,'same-list item subtree move/renumber/undo/redo',sel)
    }
    const unchanged='1. A\n1. B\n1. C\n\nP\n\nQ'
    await load(unchanged)
    const ps=pane.locator(':scope > p')
    await drag(ps.last(),ps.first());await match('1. A\n1. B\n1. C\n\nQ\n\nP')
    await page.keyboard.press('Control+z');await match(unchanged)
    const numbered='## 1. Alpha\n\n## 2. Beta\n\n## 3. Gamma\n\n[Go](#2-beta)',moved='## 1. Gamma {3-gamma}\n\n## 2. Alpha {1-alpha}\n\n## 3. Beta {2-beta}\n\n[Go](#2-beta)'
    await load(numbered);await drag(roots.nth(2),roots.first());await match(moved)
    await page.keyboard.press('Control+z');await match(numbered);await page.keyboard.press('Control+y');await match(moved)
    console.log('PASS',mode,'explicit heading renumber preserving anchor and native undo/redo')
  }
  assert.deepEqual(errors,[])
}finally{await browser.close()}
