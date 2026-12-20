// Click the split editor's fold tool on a real textarea selection, then compare
// both the editor and saved bytes. No desktop profile or user notes are read.
import assert from 'node:assert/strict'
import { mkdtemp,mkdir,readFile,writeFile,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { chromium } from 'playwright'
import { parse } from 'yaml'
import { createServer } from '../dist/server/server.js'
const tmp=await mkdtemp(path.join(tmpdir(),'lmd-fold-context-')),notes=path.join(tmp,'notes'),file=path.join(notes,'sample.md')
const marker='`lmd:toggle`',fence='```'
const examples=[
  ['real heading after indented code', ['    '+fence, '    sample','','# Title','','Tail.'],3,true],
  ['real heading after quoted fence',['> '+fence+'text','> demo','> '+fence,'','# Title','','Tail.'],4,true],
  ['heading in fenced Markdown',[fence+'markdown','# Title',fence,'','Tail.'],1,false],
  ['heading in display math',['$$','# Title','x','$$','','Tail.'],1,false],
  ['heading in HTML comment',['<!--','# Title','-->','','Tail.'],1,false],
  ['blank line in list fenced code',['- '+fence+'js','  const x=1;','','  const y=2;','  '+fence,'','Tail.'],2,false],
  ['blank line in literal fenced code',[fence+'text','first','','last',fence,'','Tail.'],2,false],
  ['blank inside math',['$$','x','','y','$$','','Tail.'],2,false],
  ['blank at start of document',['','# Chapter'],0,true],
  ['blank following ordinary heading',['# Chapter','','Body.'],1,true],
  ['blank at end of document',['End.',''],1,true],
  ['plain paragraph is not a source heading',['First line.','See # Title','End.'],1,false],
  ['inline markup in heading',['### A **bold** title','','Body.'],0,true],
  ['blank between real paragraphs',['First.','','Tail.'],1,true],
  ['real heading after longer fence',[fence+'`markdown',fence,'# Example',fence+'`','','# Title','','Tail.'],5,true],
]
const id=process.env.FOLD_TEST_PHASE||'test'
let browser,service
async function readSavedFixture(){
  // Windows may briefly deny a direct fixture read while File.Replace owns
  // the file. Retry only that transient error; keep the exact disk assertion.
  for(let attempt=0;;attempt++){
    try{return await readFile(file,'utf8')}
    catch(error){
      if(attempt>=9||!['EBUSY','EPERM','ENOENT'].includes(error.code))throw error
      await new Promise(resolve=>setTimeout(resolve,40))
    }
  }
}
try{
  await mkdir(notes);await writeFile(file,'# Scratch\n')
  const cfg=parse(await readFile(new URL('../localmd.example.yaml',import.meta.url),'utf8'))
  cfg.roots=[{id:'examples',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.ui.mode='sv';cfg.save.mode='manual';cfg.plantuml.enabled=false
  cfg.server.port=await new Promise((ok,bad)=>{const s=net.createServer().once('error',bad).listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
  const ctx=await browser.newContext({viewport:{width:1060,height:760}})
  const page=await ctx.newPage(),errors=[],failures=[]
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
  page.setDefaultTimeout(4000);page.on('pageerror',e=>errors.push(e.message));await page.goto(service.ticket())
  const f=page.frameLocator('iframe.lmd-editor'),area=f.locator('textarea.vditor-sv:visible'),tool=f.locator('[data-type=lmd-fold]')
  await area.waitFor()
  if(!await tool.isVisible())await f.getByRole('button',{name:'更多格式',exact:true}).click()
  for(const [i,[label,rows,selected,allow]] of examples.entries()){
    const original=rows.join('\n')+'\n',line=rows[selected],begin=rows.slice(0,selected).reduce((n,l)=>n+l.length+1,0)
    const heading=line.match(/^(#{1,6})\s+(.+)$/)
    const inserted=heading?`- ${heading[1]} ${marker} ${heading[2]}\n\n  - 子项`:`- ${marker} 折叠标题\n  - 子项`
    const expect=allow?rows.map((x,i)=>i===selected?inserted:x).join('\n')+'\n':original
    await area.fill(original);await area.evaluate((a,at)=>{a.focus();a.setSelectionRange(at,at)},begin+line.length)
    await tool.click()
    const actual=await area.inputValue()
    await area.focus();await page.keyboard.press('Control+s')
    for(let j=0;j<50&&await readSavedFixture()!==actual;j++)await page.waitForTimeout(80)
    const disk=await readSavedFixture()
    if(actual!==expect||disk!==expect)failures.push({label,expectedFold:allow,actualFold:actual.includes(marker),diskMatchedUI:disk===actual})
    if(process.env.LOCALMD_FOLD_CONTEXT_EVIDENCE && (i===0||i===3||i===5))await page.screenshot({path:path.join(process.env.LOCALMD_FOLD_CONTEXT_EVIDENCE,id+'-'+i+'.png')})
    console.log(actual===expect&&disk===expect?'PASS':'FAIL',label)
  }
  console.log('Findings',JSON.stringify(failures))
  assert.deepEqual(errors,[]);assert.deepEqual(failures,[])
}finally{await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true})}
