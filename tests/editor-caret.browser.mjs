// Real Chrome click-to-caret regression. Each mode/file has its own disk source.
// No private notes, system clipboard, programmatic focus or selection.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-caret-')),notes=path.join(dir,'notes')
const tick=String.fromCharCode(96),fence=tick.repeat(3),bytes=s=>Buffer.from('\uFEFF'+s.replaceAll('\n','\r\n'))
const docs={short:fence+'text\nfirst line\nconst line = "P_MARK";\nlast line\n'+fence,
  long:fence+'javascript\n'+Array.from({length:10},(_,i)=>'const row'+i+' = "'+(i===5?'P_MARK':'token'+i)+'";').join('\n')+'\n'+fence,
  inline:'Before '+tick+'start P_MARK end'+tick+' after.'}
const modes=['wysiwyg','ir']
let browser,svc
try {
  await mkdir(notes)
  const files={}
  for(const mode of modes)for(const [kind,body] of Object.entries(docs)){
    const name=mode+'-'+kind+'.md';files[name]='# Cursor\n\nClick ORIGIN first.\n\n'+body+'\n\n## Next\n\nTAIL_UNCHANGED\n'
    await writeFile(path.join(notes,name),bytes(files[name]))
  }
  const cfg=loadConfig(path.resolve('localmd.example.yaml'));cfg.roots=[{id:'qa',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
  cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
  const sock=net.createServer();await new Promise((ok,no)=>sock.once('error',no).listen(0,'127.0.0.1',ok))
  cfg.server.port=sock.address().port;await new Promise(ok=>sock.close(ok))
  svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true,args:['--disable-background-networking','--disable-component-update','--disable-sync']})
  const ctx=await browser.newContext({viewport:{width:1440,height:900}})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>r.abort())
  const page=await ctx.newPage(),errors=[]
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(6000)
  await page.goto(svc.ticket())
  const iframe=page.locator('iframe.lmd-editor'),frame=page.frameLocator('iframe.lmd-editor')
  async function point(loc,needle,index=0,fraction=.15){
    await loc.scrollIntoViewIfNeeded()
    const hit=await loc.evaluate((el,{needle,index,fraction})=>{
      const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
      for(let n=it.nextNode();n;n=it.nextNode()){
        const start=n.textContent.indexOf(needle);if(start<0)continue
        const r=document.createRange();r.setStart(n,start+index);r.setEnd(n,start+index+1)
        const b=r.getBoundingClientRect();if(!b.width||!b.height)continue
        const x=b.x+b.width*fraction,y=b.y+b.height/2,e=document.elementFromPoint(x,y)
        if(e&&el.contains(e))return {x,y,cursor:getComputedStyle(e).cursor}
      }
      throw Error('No unobstructed rendered glyph for '+needle)
    },{needle,index,fraction})
    const box=await iframe.boundingBox();assert.ok(box);return {...hit,x:box.x+hit.x,y:box.y+hit.y}
  }
  for(const mode of modes)for(const kind of Object.keys(docs)){
    const name=mode+'-'+kind+'.md',pane=frame.locator('.vditor-'+mode+' > .vditor-reset:visible')
    await page.keyboard.press('Control+k');await page.getByRole('combobox').first().fill(name);await page.getByRole('option').filter({hasText:name}).first().click()
    await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    await page.getByRole('button',{name:mode==='ir'?'即时渲染':'所见即所得',exact:true}).click()
    const origin=await point(pane.locator('p').filter({hasText:'ORIGIN'}).first(),'ORIGIN')
    await page.mouse.click(origin.x,origin.y)
    const target=kind==='inline'?pane.locator('code:visible').filter({hasText:'P_MARK'}).first():
      pane.locator('[data-type=code-block]').first().locator('.vditor-'+mode+'__preview > code:visible')
    const click=await point(target,'P_MARK')
    assert.notEqual(click.cursor,'pointer',name+' editable code must not imply navigation')
    await page.mouse.click(click.x,click.y);await page.keyboard.type('ZZ')
    const response=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok())
    await page.keyboard.press('Control+s');await response
    const expected=bytes(files[name].replace('P_MARK','ZZP_MARK'))
    assert.deepEqual(await readFile(path.join(notes,name)),expected,name+' first click must insert at the pointed glyph')
    if(kind!=='inline'){
      const active=pane.locator(mode==='ir'?'.vditor-ir__marker--pre:visible > code':'.vditor-wysiwyg__pre:visible > code').first()
      const start=await point(active,'P_MARK'),end=await point(active,'P_MARK',5,.85)
      await page.mouse.move(start.x,start.y);await page.mouse.down()
      try{await page.mouse.move(end.x,end.y,{steps:8})}finally{await page.mouse.up()}
      assert.equal(await active.evaluate(()=>getSelection().toString()),'P_MARK',name+' native drag selection is preserved')
      await page.mouse.dblclick(start.x,start.y)
      assert.equal(await active.evaluate(()=>getSelection().toString()),'ZZP_MARK',name+' native double-click selection is preserved')
      assert.deepEqual(await readFile(path.join(notes,name)),expected)
    }
  }
  assert.deepEqual(errors,[]);console.log('PASS 6 first-click exact saves, 6 code hovers and 8 native drag/double-click selections')
}finally{try{await browser?.close()}finally{try{await svc?.close()}finally{await rm(dir,{recursive:true,force:true})}}}
