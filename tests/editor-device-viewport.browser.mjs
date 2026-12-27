// QA-SKY-001. Test the actual host and opaque editor with Chrome, never the live notebook.
// Chrome 159 DevTools can mis-size opaque out-of-process frames if browser and emulated
// device pixel ratios differ. Match both here; do not compensate with CSS or remove the sandbox.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const root=await fs.mkdtemp(path.join(os.tmpdir(),'lmd-sky-device-'))
const notes=path.join(root,'notes'), file=path.join(notes,'synthetic.md')
const text='# QA 移动视口\n\n'+Array.from({length:18},(_,i)=>
  '## Section '+(i+1)+'\n\n段落 **bold** and *italic*.\n\n- first\n- second\n\n> block quote\n\n| A | B |\n| --- | --- |\n| 1 | 2 |'
).join('\n\n')+'\n\nQA-END-001\n'
async function freePort(port=0){
  const s=net.createServer()
  return await new Promise((ok,reject)=>s.once('error',reject).listen(port,'127.0.0.1',()=>{
    const chosen=s.address().port;s.close(e=>e?reject(e):ok(chosen))
  }))
}
const cases=[
  {name:'desktop',size:{width:1360,height:850},dpr:1},
  {name:'narrow desktop',size:{width:393,height:852},dpr:1},
  {name:'mobile refresh',size:{width:393,height:852},dpr:3,mobile:true},
  {name:'mobile reading',size:{width:393,height:852},dpr:3,mobile:true,read:true}
]
let svc,browser,port
const errors=[],writes=[]
try {
  await fs.mkdir(notes);await fs.writeFile(file,text)
  const stamp=(await fs.stat(file,{bigint:true})).mtimeNs
  const cfg=loadConfig(path.resolve('localmd.example.yaml'))
  cfg.server.port=port=await freePort();cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
  cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.lan.enabled=cfg.plantuml.enabled=cfg.logging.enabled=false;cfg.save.mode='manual'
  svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
  for(const dpr of [1,3]){
    browser=await chromium.launch({channel:'chrome',headless:true,args:['--force-device-scale-factor='+dpr]})
    for(const {name,size,mobile,read} of cases.filter(k=>k.dpr===dpr)){
      // Match the reporter's order: switch an open desktop page into device mode and reload.
      const launchSize=mobile?{width:1024,height:768}:size
      const ctx=await browser.newContext({viewport:launchSize,screen:launchSize,deviceScaleFactor:dpr,locale:'zh-CN'})
      try {
        const p=await ctx.newPage();p.setDefaultTimeout(8000)
        p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(r.method()==='PUT'&&/\/drafts|\/content$/.test(new URL(r.url()).pathname))writes.push(r.url())})
        await p.goto(svc.ticket());const el=p.locator('iframe.lmd-editor[aria-busy=false]');await el.waitFor()
        const session=await ctx.newCDPSession(p)
        if(mobile){
          await session.send('Emulation.setDeviceMetricsOverride',{...size,screenWidth:size.width,screenHeight:size.height,mobile:true,deviceScaleFactor:dpr})
          await session.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
          await p.reload();await el.waitFor()
        }
        assert.equal(await el.getAttribute('sandbox'),'allow-scripts')
        const frame=p.frameLocator('iframe.lmd-editor')
        if(read){await p.getByRole('button',{name:'更多',exact:true}).click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await frame.locator('html[data-reading=yes]').waitFor()}
        const pane=frame.locator((read?'.vditor-preview':'.vditor-wysiwyg')+' > .vditor-reset:visible')
        await pane.getByText('QA-END-001',{exact:true}).waitFor({state:'attached'})
        const box=await el.boundingBox(),dim=await pane.evaluate(e=>({w:innerWidth,h:innerHeight,heading:e.querySelector('h1').getBoundingClientRect().width}))
        assert.ok(Math.abs(dim.w-box.width)<=2&&Math.abs(dim.h-box.height)<=2,name+': child layout viewport differs from host iframe '+JSON.stringify({box,dim}))
        assert.ok(dim.heading>=Math.min(320,box.width-50),name+': body column unexpectedly narrow')
        const measure=()=>pane.evaluate(e=>{
          const scroll=e.closest('.vditor-preview')||e,r=scroll.getBoundingClientRect(),marker=[...e.querySelectorAll('p')].find(n=>n.textContent.trim()==='QA-END-001').getBoundingClientRect()
          return {scroll:scroll.scrollTop,visible:marker.top>=Math.max(0,r.top)-1&&marker.bottom<=Math.min(innerHeight,r.bottom)+1}
        })
        const start=await measure();assert.equal(start.visible,false)
        const x=Math.floor(box.x+box.width*.6),y=Math.floor(box.y+box.height*.6)
        let swipe
        if(mobile){
          await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]})
          for(let i=1;i<=8;i++){await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-i*18}]});await p.waitForTimeout(16)}
          await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
          for(let i=0;i<12;i++){swipe=await measure();if(swipe.scroll>start.scroll)break;await p.waitForTimeout(50)}
          assert.ok(swipe.scroll>start.scroll,name+': touchscreen swipe did not scroll the editor')
        }
        await p.mouse.move(x,y)
        let end
        for(let i=0;i<12;i++){await p.mouse.wheel(0,3600);await p.waitForTimeout(90);end=await measure();if(end.visible)break}
        assert.ok(end.visible,name+': wheel cannot reach document end')
        console.log('PASS',name,JSON.stringify({box,child:dim,swipe:swipe?.scroll,wheel:end.scroll}))
      }finally{await ctx.close()}
    }
    assert.equal(browser.contexts().length,0);await browser.close();browser=undefined
  }
  assert.equal(await fs.readFile(file,'utf8'),text);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stamp)
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[])
}finally{
  await browser?.close();await svc?.close()
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('lmd-sky-device-'))
  await fs.rm(root,{recursive:true,force:true,maxRetries:4})
  if(port)assert.equal(await freePort(port),port)
}
