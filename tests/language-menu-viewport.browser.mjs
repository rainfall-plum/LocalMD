// Exercise the actual app and its iframe with synthetic Markdown. Never touches a user's notes.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {parse} from 'yaml'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'

const exe=process.env.LOCALMD_BROWSER_EXECUTABLE,evidence=process.env.LOCALMD_PICKER_EVIDENCE
const browser=await chromium.launch(exe?{executablePath:exe}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const fence=String.fromCharCode(96).repeat(3),singleBlock=fence+'powershell\nWrite-Host "Hello"\n'+fence+'\n'
const metrics=[]
if(evidence)await mkdir(evidence,{recursive:true})
async function liveGeometry(list){
  return list.evaluate(l=>{
    const menu=l.parentElement,selected=l.querySelector('[aria-selected=true]'),active=l.querySelector('.active')
    const viewport={width:innerWidth,height:innerHeight},box=el=>{
      const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,height:r.height}
    }
    const hit=el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2))}
    const bounds=box(l),row=box(active)
    return {viewport,menu:box(menu),list:bounds,active:row,listHeight:l.clientHeight,scroll:l.scrollTop,
      activeVisible:row.top>=bounds.top-1&&row.bottom<=bounds.bottom+1&&hit(active),
      activeName:active.textContent,selectedName:selected?.textContent,
      searchReachable:hit(menu.querySelector('input')),manualReachable:hit(menu.querySelector('button'))}
  })
}
try{
  for(const [width,height,touch,dark] of [[1280,800,false,false],[768,700,false,true],[390,844,true,false],[320,350,true,true],[320,276,false,false]]){
    // Between a heading and a paragraph the panel also has both move actions;
    // this reproduces the flex-wrap which used to clip the left of the menu.
    const source=width===320&&height===350?'# QA\n\n'+singleBlock+'\nTail\n':singleBlock
    let app,ctx
    const dir=await mkdtemp(path.join(tmpdir(),'localmd-language-menu-'))
    try{
      const notes=path.join(dir,'notes'),file=path.join(notes,'sample.md');await mkdir(notes);await writeFile(file,source)
      const cfg=parse(await readFile('localmd.example.yaml','utf8'));cfg.roots=[{id:'test',path:notes,access:'edit'}]
      Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.plantuml.enabled=false
      cfg.server.port=await new Promise((ok,fail)=>{const sock=net.createServer().once('error',fail).listen(0,'127.0.0.1',()=>{const port=sock.address().port;sock.close(()=>ok(port))})})
      app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
      ctx=await browser.newContext({viewport:{width,height},hasTouch:touch,colorScheme:dark?'dark':'light'})
      const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(7000)
      await page.goto(app.ticket());const frame=page.frameLocator('iframe.lmd-editor')
      await frame.locator('.vditor-wysiwyg__preview code').first().click()
      const rule=frame.getByRole('button',{name:'代码语言',exact:true}), enter=touch?'tap':'click'
      await rule[enter]();const search=frame.getByRole('combobox',{name:'搜索代码语言'}),list=frame.getByRole('listbox',{name:'语言列表'});await search.waitFor()
      const m=await liveGeometry(list),b=m.menu,v=m.viewport
      metrics.push({width,height,touch,dark,...m})
      if(evidence){await writeFile(path.join(evidence,'geometry.json'),JSON.stringify(metrics,null,2));await page.screenshot({path:path.join(evidence,width+'x'+height+'.png')})}
      assert.ok(b.left>=0&&b.right<=v.width+1&&b.top>=0&&b.bottom<=v.height+1,'picker inside iframe '+JSON.stringify(m))
      assert.equal(m.activeName,'PowerShell')
      assert.ok(m.activeVisible&&m.searchReachable&&m.manualReachable&&m.listHeight>=29,'selection and all menu regions reachable '+JSON.stringify(m))
      if(width===1280){
        await page.setViewportSize({width:320,height:350})
        await list.evaluate(el=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))))
        const reflow=await liveGeometry(list)
        assert.ok(reflow.menu.left>=0&&reflow.menu.right<=320&&reflow.activeVisible&&reflow.manualReachable,'expanded menu follows viewport and active option '+JSON.stringify(reflow))
      }
      const block=frame.locator('.vditor-wysiwyg__pre code').first();await search.press('ArrowDown')
      const n=await liveGeometry(list);assert.ok(n.activeVisible&&n.activeName!==m.activeName,'keyboard navigation stays visible')
      await search.press('Escape');await search.waitFor({state:'hidden'});assert.ok(await rule.evaluate(el=>document.activeElement===el))
      await rule[enter]();await search.fill('python');await search.press('Enter');assert.equal((await rule.innerText()).trim(),'Python')
      assert.match(await block.textContent(),/Write-Host "Hello"/)
      await page.keyboard.press('Control+s')
      const expected=source.replace('powershell','python')
      for(let i=0;i<60&&await readFile(file,'utf8')!==expected;i++)await page.waitForTimeout(60)
      assert.equal(await readFile(file,'utf8'),expected);assert.deepEqual(errors,[])
      console.log('PASS '+width+'×'+height,JSON.stringify(m))
    }finally{await ctx?.close();await app?.close();await rm(dir,{force:true,recursive:true})}
  }
}finally{await browser.close()}
