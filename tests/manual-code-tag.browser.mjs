// A real iframe, an isolated state directory, and a Markdown file owned by this test.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
import {fixtureSaveReceipt} from './browser-fixture-save-receipt.mjs'

const project=process.cwd(), stage=process.env.LOCALMD_STAGED_ROOT
const evidence=process.env.LOCALMD_MANUAL_EVIDENCE
const fence=String.fromCharCode(96).repeat(3), tag='custom-dsl-9'
const source='# Top\n\n'+fence+'text\nKEEP THIS BODY\n'+fence+'\n\nTail.\n'
const failures=[],saveProof=[]
async function geometry(el){
  return el.evaluate(e=>{
    const p=e.closest('.vditor-panel--none'), rect=n=>{const {x,y,width,height}=n.getBoundingClientRect();return {x,y,width,height}}
    const {x,y,width,height}=e.getBoundingClientRect()
    return {panel:rect(p),control:rect(e),frame:innerWidth,hit:e.contains(document.elementFromPoint(x+width/2,y+height/2)),focus:document.activeElement===e}
  })
}
const publish=()=>process.env.QA_SAVE_EVIDENCE?writeFile(process.env.QA_SAVE_EVIDENCE,JSON.stringify(saveProof,null,2)):Promise.resolve()
const browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
try{
  if(evidence)await mkdir(evidence,{recursive:true})
  for (const [width,height,touch] of [[1440,900,false],[390,844,true],[320,350,true]]) {
    const dir=await mkdtemp(path.join(tmpdir(),'localmd-manual-tag-'))
    let ctx,app,receipt
    const proof={width,height,touch,pass:false,cleanup:{}};saveProof.push(proof)
    try{
      process.chdir(project)
      const cfg=loadConfig('localmd.example.yaml'),notes=path.join(dir,'notes'),file=path.join(notes,'tags.md')
      await mkdir(notes);await writeFile(file,source)
      cfg.roots=[{id:'fixture',path:notes,access:'edit'}]
      Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.plantuml.enabled=false
      cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail).listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>ok(port))})})
      if(stage)process.chdir(stage)
      app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
      ctx=await browser.newContext({viewport:{width,height},hasTouch:touch})
      const page=await ctx.newPage(),errors=[]
      page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(6500)
      await page.goto(app.ticket());const f=page.frameLocator('iframe.lmd-editor')
      const rule=f.getByRole('button',{name:'代码语言',exact:true}),manual=f.getByRole('textbox',{name:'手动输入代码语言',exact:true})
      const begin=async()=>{await rule.click();await f.getByRole('button',{name:'手动输入标签…'}).click();await manual.waitFor()}
      const shot=label=>evidence?page.screenshot({path:path.join(evidence,width+'-'+label+'.png')}):Promise.resolve()
      await f.locator('.vditor-wysiwyg__preview code').first().click()
      receipt=await fixtureSaveReceipt(page,app.origin,{rootId:'fixture',docPath:'tags.md',file,proof,sampleMs:process.env.QA_SAVE_EVIDENCE?60:0,timeout:4800})
      await receipt.stable('initial',source)
      const before=await geometry(rule);await shot('picker')
      await begin()
      const after=await geometry(manual);await shot('manual')
      console.log('geometry',width,JSON.stringify({before,after}))
      for(const key of ['x','y','width','height']){
        assert.ok(Math.abs(before.panel[key]-after.panel[key])<=1,'manual entry changed panel '+key)
        assert.ok(Math.abs(before.control[key]-after.control[key])<=1,'manual entry moved/resized field '+key)
      }
      assert.ok(after.hit&&after.focus&&after.panel.x>=0&&after.panel.x+after.panel.width<=after.frame+1)
      await manual.fill('discard-me')
      await manual.dispatchEvent('keydown',{key:'Enter',isComposing:true,keyCode:229})
      assert.ok(await manual.evaluate(e=>document.activeElement===e),'IME confirmation is not a tag commit')
      await manual.press('Escape')
      assert.ok(await rule.evaluate(e=>document.activeElement===e))
      assert.equal((await rule.innerText()).trim(),'plaintext')
      await page.keyboard.press('Control+s');await receipt.stable('IME/Escape discard and no-op save',source)
      await begin();await manual.fill(tag);await manual.press('Enter')
      assert.equal((await rule.innerText()).trim(),tag)
      assert.ok(await rule.evaluate(e=>document.activeElement===e))
      const expected=source.replace(fence+'text\n',fence+tag+'\n')
      const enterRev=await receipt.save('Enter then Ctrl+S',source,expected,()=>page.keyboard.press('Control+s'))
      await page.reload()
      await f.locator('.vditor-wysiwyg__preview code.language-'+tag).click()
      await receipt.stable('Enter save actual reopen',expected,enterRev)
      await begin();assert.equal(await manual.inputValue(),tag)
      await manual.fill('save-without-enter')
      const direct=expected.replace(tag,'save-without-enter')
      const directRev=await receipt.save('Ctrl+S inside manual input',expected,direct,()=>manual.press('Control+s'))
      await receipt.stable('manual-input save in same editor',direct,directRev)
      await begin();await manual.fill(tag);await manual.press('Tab')
      // Tab may leave the iframe at a narrow viewport and dismiss its panel.
      // Require the actual edit on disk, not a popover that should be closed.
      await manual.waitFor({state:'hidden'})
      const tabRev=await receipt.save('Tab commit then Ctrl+S',direct,expected,()=>page.keyboard.press('Control+s'))
      if(width===1440){
        await page.getByRole('button',{name:'即时渲染',exact:true}).click()
        await f.locator('.vditor-ir__preview code.language-'+tag).waitFor({state:'attached'})
        await page.getByRole('button',{name:'分屏预览',exact:true}).click()
        assert.equal(await f.locator('textarea.vditor-sv').inputValue(),expected)
        await page.getByRole('button',{name:'所见即所得',exact:true}).click()
        await f.locator('.vditor-wysiwyg__preview code.language-'+tag).click()
        assert.equal((await rule.innerText()).trim(),tag)
      }
      await page.reload();await f.locator('.vditor-wysiwyg__preview code.language-'+tag).click()
      assert.equal((await rule.innerText()).trim(),tag)
      await receipt.stable('Tab save actual reopen',expected,tabRev)
      assert.deepEqual(errors,[]);proof.pass=true;console.log('PASS manual entry',width+'x'+height)
    }catch(e){proof.error=String(e.stack||e);failures.push(width+': '+e.message);console.error(e.stack)}
    finally{receipt?.dispose();await ctx?.close();await app?.close();process.chdir(project);await rm(dir,{recursive:true,force:true,maxRetries:3});proof.cleanup={context:true,service:true,fixture:true};await publish()}
  }
}finally{await browser.close()}
assert.deepEqual(failures,[])