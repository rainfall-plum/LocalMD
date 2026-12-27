import assert from 'node:assert/strict'

import { chromium } from 'playwright'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, utimes, realpath } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
const build=path.resolve(process.env.LOCALMD_STAGED_ROOT || process.cwd())
process.chdir(build)
const {loadConfig}=await import(pathToFileURL(path.join(build,'dist/server/config.js')))
const {createServer}=await import(pathToFileURL(path.join(build,'dist/server/server.js')))
const tmpRoot=await realpath(os.tmpdir())
const fixture=await mkdtemp(path.join(tmpRoot,'LocalMD-R03-tables-'))
const notes=path.join(fixture,'notes'), shots=process.env.LOCALMD_R03_EVIDENCE
const code=String.fromCharCode(96)
const row=(parts)=>'| '+parts.join(' | ')+' |'
const header=['KEY','DETAIL','VALUE'], separator=[':---',':---:','---:']
const contents=[['A 🧩','**BOLD**','41'],['B 中文',code+'code \\| literal'+code,'42'],['C','[ANCHOR](#endmark)','43']]
const canonical=[row(header),row(separator),...contents.map(row)].join('\n')
const escapeTable=[row(header),row(separator),...Array.from({length:6},(_,i)=>row(['P'+(i+1),code+'a'+'\\'.repeat(i+1)+'|b'+code,String(i+90)]))].join('\n')
const neighboring=[row(['N','NEIGHBOR']),row(['---','---']),row(['77','sentinel'])].join('\n')
const beforeTable=id=>'# Test '+id+'\n\n'+(id==='ir-escapes'?('Ordinary code '+code+'x|y'+code+' with pipe.\n\n'+code.repeat(3)+'text\n'+row(['EXAMPLE','X|Y'])+'\n'+code.repeat(3)+'\n\n'):'')+'PRE_MARKER\n\n'
const afterTable='\n\nAFTER_MARKER\n\n'+neighboring+'\n\n## endmark\n\nEND_MARKER\n'
const body=(id,table=id==='ir-escapes'?escapeTable:canonical)=>beforeTable(id)+table+afterTable
const bytes=text=>Buffer.from('\ufeff'+text.replaceAll('\n','\r\n'))
const digest=buffer=>createHash('sha256').update(buffer).digest('hex')
const cases=['wys-nav','ir-nav','wys-complex','ir-complex','wys-structure','ir-structure','wys-enter','ir-enter','ir-escapes','split-source','wys-pipe','ir-pipe','wys-dimensions','wys-pipepaste','ir-pipepaste','wys-pipereplace','ir-pipereplace'].map(id=>({id,file:path.join(notes,id+'.md')}))
const nname='NonTarget.md',npath=path.join(notes,nname),neighbors=bytes('# untouched\n\nORIGINAL\n')
const cfg=loadConfig(path.join(build,'localmd.example.yaml'))
cfg.roots=[{id:'fixture',path:notes,access:'edit'}]; cfg.storage.stateDir=path.join(fixture,'state'); cfg.storage.imageDir=path.join(fixture,'images')
cfg.lan.sharesFile=path.join(fixture,'disabled.yaml'); cfg.plantuml.enabled=false; cfg.save.mode='manual'
cfg.ui.mode='wysiwyg'
const results=[],failures=[],pageErrors=[],external=[],writes=[]
let browser,svc,ctx
const modeName={wys:'所见即所得',ir:'即时渲染',split:'分屏预览'}
const paneName={wys:'.vditor-wysiwyg > .vditor-reset:visible',ir:'.vditor-ir > .vditor-reset:visible'}
try{
 process.chdir(build)
 await mkdir(notes)
 if(shots)await mkdir(shots,{recursive:true})
 for(const [i,c] of cases.entries()){await writeFile(c.file,bytes(body(c.id)));const d=new Date(1700000000000-i*1000);await utimes(c.file,d,d)}
 await writeFile(npath,neighbors);const neighborStamp=(await stat(npath,{bigint:true})).mtimeNs
 cfg.server.port=await new Promise((r,j)=>{const s=net.createServer().once('error',j).listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>r(n))})})
 assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({channel:'chrome',headless:true})
 for(const c of cases){
  if(process.argv[2]&&!c.id.includes(process.argv[2]))continue
  const mode=c.id.split('-')[0], test=c.id.split('-')[1], viewport={width:1440,height:900}
  ctx=await browser.newContext({viewport,...(test.startsWith('pipe')&&test!=='pipe'?{permissions:['clipboard-read','clipboard-write']}:{}),colorScheme:mode==='ir'?'dark':'light'})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{external.push(r.request().url());return r.abort()})
  const p=await ctx.newPage(),f=p.frameLocator('iframe.lmd-editor')
  p.setDefaultTimeout(6500);p.on('pageerror',e=>pageErrors.push(c.id+': '+e.message))
  p.on('response',r=>{if(r.request().method()==='PUT'&&r.url().endsWith('/content'))writes.push({id:c.id,status:r.status()})})
  const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const pane=mode==='split'?null:f.locator(paneName[mode]), target=()=>pane.locator('table').first()
  const cell=(r,col)=>target().locator('tr').nth(r).locator('th, td').nth(col)
  const select=async(r,col)=>{await cell(r,col).click();assert.equal(await selected(),r+':'+col,'caret after click')}
  const selected=()=>target().evaluate(t=>{const n=getSelection()?.focusNode,e=n?.nodeType===1?n:n?.parentElement;const box=e?.closest('th,td');return box?.closest('table')===t?box.parentElement.rowIndex+':'+box.cellIndex:null})
  const snapshot=()=>target().evaluate(t=>Array.from(t.rows,row=>Array.from(row.cells,c=>c.textContent.replace(/\u200b/g,'').trim())))
  const shape=()=>target().evaluate(t=>[...t.rows].map(r=>r.cells.length))
  const key=async(k,r,col)=>{await p.keyboard.press(k);assert.equal(await selected(),r+':'+col,k+' destination')}
  const stable=async()=>{await p.waitForTimeout(270);await ready()}
  const step=(label,evidence)=>results.push({case:c.id,label,evidence})
  const switchMode=async name=>{await p.getByRole('button',{name:modeName[name],exact:true}).click();await ready()}
  const guard=async()=>{assert.equal(await f.locator('#guard').isVisible(),false,'source preservation should not require explicit conversion for this portable canonical table')}
  const outside=async text=>{
   assert.ok(text.startsWith(beforeTable(c.id)),'preceding heading/paragraph changed');assert.ok(text.endsWith(afterTable),'following paragraph/table/note changed')
   assert.ok((await readFile(npath)).equals(neighbors),'neighbor file changed');assert.equal((await stat(npath,{bigint:true})).mtimeNs,neighborStamp)
  }
  const endCase=async(checkText,expectedMode=mode)=>{
   const expectedWrites=writes.length
   const save=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content'),{timeout:6500})
   await p.keyboard.press('Control+s');assert.ok((await save).ok(),'Ctrl+S failed');await stable()
   assert.equal(writes.length,expectedWrites+1,'one explicit body save')
   const disk=await readFile(c.file);assert.ok(disk.subarray(0,3).equals(Buffer.from([239,187,191])),'BOM preserved')
   const text=disk.toString('utf8').replace(/^\ufeff/,'').replace(/\r\n/g,'\n')
   assert.equal(disk.toString('utf8').replace(/\r\n/g,'').includes('\n'),false,'literal LF leaked into CRLF file')
   await outside(text);await checkText(text)
   step('saved original bytes, no neighbor changes',digest(disk))
   await p.reload();await ready()
   if(expectedMode!=='split'){if(!(await f.locator(paneName[expectedMode]).isVisible()))await switchMode(expectedMode);await f.locator(paneName[expectedMode]).locator('table').first().waitFor();assert.equal(await f.locator(paneName[expectedMode]).locator('table').count(),2)}
   await switchMode('split')
   assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),text,'reopen source disk equality')
   step('cold page reload + split text agrees with disk',digest(disk))
   if(shots)await p.screenshot({path:path.join(shots,c.id+'-reopened.png')})
  }
  try{
   await p.goto(svc.ticket());await ready()
   await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md')
   await p.getByRole('option').filter({hasText:c.id+'.md'}).first().click();await p.waitForFunction(title=>document.title===title,c.id);await ready()
   if(mode!=='wys')await switchMode(mode)
   await guard()
   if(mode!=='split'){
    await target().waitFor();assert.deepEqual(await shape(),Array(c.id==='ir-escapes'?7:4).fill(3));assert.equal(await pane.locator('table').count(),2)
    step('table geometry 4 rows × 3 cells',await shape())
   }
   if(test==='pipepaste'||test==='pipereplace'){
    const before=await snapshot(),paste=async input=>{await p.evaluate(text=>navigator.clipboard.writeText(text),input);await p.keyboard.press('Control+v')}
    await select(1,2);await p.keyboard.press('End')
    await paste('p|q\nNEXT');await stable()
    assert.deepEqual(await snapshot(),before,'unsafe multiline clipboard must not change cells')
    assert.ok(await f.locator('.vditor-tip').textContent(),'unsafe clipboard rejection remains explicit')
    await select(1,2);await p.keyboard.press('End')
    if(test==='pipereplace')await p.keyboard.press('Shift+Home')
    await paste('p|q');await stable()
    const after=await snapshot(),expected=test==='pipereplace'?'p\\|q':'41p\\|q'
    assert.equal(await selected(),'1:2')
    assert.equal(after[1][2],expected)
    assert.deepEqual(after.map((r,i)=>i===1?[...r.slice(0,2),before[1][2]]:r),before)
    await p.keyboard.press('Control+z');await stable();assert.deepEqual(await snapshot(),before,'clipboard undo')
    await p.keyboard.press('Control+y');await stable();assert.deepEqual(await snapshot(),after,'clipboard redo')
    step('same-cell single-line clipboard, guarded multiline, caret, undo/redo',after[1])
    await endCase(text=>{assert.ok(text.includes(expected));assert.match(text,/code \\\| literal/)})
   }else if(test==='pipe'){
    const before=await snapshot()
    await select(1,2);await p.keyboard.press('End');await p.keyboard.type('p');await stable()
    await p.keyboard.press('Shift+Backslash')
    assert.equal(await selected(),'1:2','pipe must not move the caret')
    await p.keyboard.type('q');await stable()
    assert.equal(await selected(),'1:2');const after=await snapshot()
    assert.deepEqual(after.map((r,i)=>i===1?[...r.slice(0,2),before[1][2]]:r),before)
    assert.equal(after[1][2].replace('\\|','|'),'41p|q')
    await p.keyboard.press('Control+z');await stable()
    assert.equal((await snapshot())[1][2],'41p','undo typed pipe and suffix in the original cell')
    await p.keyboard.press('Control+y');await stable();assert.deepEqual(await snapshot(),after)
    await endCase(text=>{assert.match(text,/\|\s*41p\\\|q\s*\|/);assert.match(text,/code \\\| literal/)})
   }else if(test==='dimensions'){
    await select(1,2)
    const panel=f.locator('.vditor-panel--none[data-lmd-title="表格设置"]:visible'),inputs=panel.locator('.lmd-table-dimensions input')
    await inputs.first().waitFor()
    let rowCount=4,colCount=3
    for(const action of ['上方插入','下方插入','左边插入','右边插入']){
     await panel.getByRole('button',{name:new RegExp(action)}).click()
     const dims=(await shape()),counts=await inputs.evaluateAll(es=>es.map(e=>Number(e.value)))
     if(action==='上方插入'||action==='下方插入')rowCount++;else colCount++
     assert.deepEqual(dims,Array(rowCount).fill(colCount),'actual geometry after '+action)
     assert.deepEqual(counts,[rowCount,colCount],'immediate counts after '+action)
    }
    await endCase(text=>{assert.match(text,/41/);assert.match(text,/code \\\| literal/)})
   }else if(test==='nav'){
    await select(0,0);await key('Tab',0,1);await key('Tab',0,2);await key('Tab',1,0)
    await key('Shift+Tab',0,2);await key('Tab',1,0);await key('Tab',1,1);await key('Tab',1,2)
    await key('Tab',2,0);await key('Shift+Tab',1,2)
    step('9 actual Tab transitions, header/data row boundaries',await selected())
    const before=await snapshot()
    await p.keyboard.insertText('97');await stable()
    const edited=await snapshot();assert.notDeepEqual(edited,before)
    assert.deepEqual(edited.map((r,i)=>r.map((v,j)=>i===1&&j===2?'ORIGINAL':v)),before.map((r,i)=>r.map((v,j)=>i===1&&j===2?'ORIGINAL':v)),'keyboard edit mutated adjacent cell')
    assert.equal(edited[1][2],'97','Tab selected editable destination text')
    step('typing after Tab changes only destination',edited[1])
    await p.keyboard.press('Control+z');await stable();assert.deepEqual(await snapshot(),before,'undo neighboring values')
    await p.keyboard.press('Control+y');await stable();assert.deepEqual(await snapshot(),edited,'redo destination & neighbors')
    step('undo/redo restores exact logical cell values',edited[1])
    await endCase(text=>{assert.match(text,/\|\s*A 🧩\s*\|\s*\*\*BOLD\*\*\s*\|\s*97\s*\|/);assert.match(text,/code \\\| literal/);assert.match(text,/\[ANCHOR\]\(#endmark\)/)})
   }else if(test==='complex'){
    const fields=[{r:1,c:1,selector:'strong',mark:'Q'},{r:2,c:1,selector:'code',mark:'R'},{r:3,c:1,selector:mode==='ir'?'.vditor-ir__link':'a',mark:'S'}]
    const originals=await snapshot(),records=[]
    for(const data of fields){
     const t=cell(data.r,data.c).locator(data.selector).first()
     await t.click()
     const here=await t.evaluate(el=>{
      const selection=getSelection(),n=selection?.focusNode
      if(!selection?.isCollapsed||!n||!el.contains(n)||n.nodeType!==3)return null
      return {offset:selection.focusOffset,raw:n.textContent}
     })
     assert.ok(here,'real click should land inside '+data.selector+' text')
     assert.ok(here.offset>=0&&here.offset<=here.raw.length)
     await p.keyboard.insertText(data.mark);await stable()
     const wanted=(here.raw.slice(0,here.offset)+data.mark+here.raw.slice(here.offset)).replace(/\u200b/g,'').trim()
     const actual=(await t.textContent()).replace(/\u200b/g,'').trim()
     assert.equal(actual,wanted,'single keystroke edits expected text within complex cell')
     records.push({selector:data.selector,wanted})
     const all=await snapshot();for(let i=0;i<originals.length;i++)for(let j=0;j<3;j++)if(j!==1 || i===0)assert.equal(all[i][j],originals[i][j],'complex cell edit changed adjacent value')
     if(shots)await p.screenshot({path:path.join(shots,c.id+'-edit-'+data.mark+'.png')})
    }
    step('three actual clicks/keystrokes preserve strong/code/link structures',records)
    await endCase(text=>{assert.ok(text.includes('**'+records[0].wanted+'**'));assert.ok(text.includes(code+records[1].wanted.replace(/\|/g,'\\|')+code));assert.ok(text.includes('['+records[2].wanted+'](#endmark)'))})
   }else if(test==='structure'){
    const before=await snapshot()
    await select(2,1);await p.keyboard.press('Control+=');await stable()
    assert.deepEqual(await shape(),[3,3,3,3,3]);assert.deepEqual((await snapshot()).filter((_,i)=>i!==3),before)
    step('keyboard insert data row below complex cell',await shape())
    await select(3,0);await p.keyboard.press('Control+-');await stable();assert.deepEqual(await snapshot(),before)
    step('keyboard delete inserted row only',await shape())
    await select(2,0);await p.keyboard.press('Control+Shift+Equal');await stable()
    assert.deepEqual(await shape(),[4,4,4,4])
    const widened=await snapshot();assert.deepEqual(widened.map(r=>r.filter((_,j)=>j!==1)),before)
    step('keyboard insert next column',await shape())
    await select(1,1);await p.keyboard.press('Control+Shift+Minus');await stable();assert.deepEqual(await snapshot(),before)
    step('delete inserted column with complex cells intact',await shape())
    await cell(1,1).locator('strong').click();assert.equal(await selected(),'1:1');await p.keyboard.press('Control+Shift+L');await stable()
    assert.deepEqual(await snapshot(),before)
    const alignment=await target().evaluate(t=>[...t.rows[0].cells].map(c=>c.getAttribute('align')||getComputedStyle(c).textAlign))
    assert.ok(/left/.test(alignment[1]),'changed only middle column alignment')
    step('shortcuts changed alignment with same cell values',alignment)
    if(shots)await p.screenshot({path:path.join(shots,c.id+'-align.png')})
    await endCase(text=>{assert.match(text,/\*\*BOLD\*\*/);assert.match(text,/code \\\| literal/);assert.match(text,/\[ANCHOR\]\(#endmark\)/)})
   }else if(test==='enter'){
    await select(1,2)
    await p.keyboard.press('End');await p.keyboard.insertText('TAIL')
    for(let i=0;i<4;i++)await p.keyboard.press('ArrowLeft')
    await p.keyboard.press('Enter');await p.keyboard.insertText('BREAK')
    await stable()
    assert.equal(await selected(),'1:2','Enter kept editing selected cell')
    const snap=await snapshot();assert.deepEqual(await shape(),[3,3,3,3]);assert.match(snap[1][2],/41.*BREAK.*TAIL/s)
    step('Enter + text retains both sides of original cell',snap[1][2])
    await switchMode('split');const source=f.locator('textarea.vditor-sv:visible');const entered=await source.inputValue()
    await outside(entered);assert.match(entered,/41.*BREAK.*TAIL/s)
    const rowLine=entered.split('\n').find(line=>line.includes('A 🧩'));assert.ok(rowLine?.includes('TAIL')&&rowLine?.includes('BREAK'),'soft line break may not lose the cell when serializing')
    step('soft break source remains one intact table row',rowLine)
    await source.press('End');await endCase(text=>{assert.match(text,/41.*BREAK.*TAIL/s)},'split')
   }else if(test==='escapes'){
    const inspect=async(suffix='')=>{assert.deepEqual(await shape(),Array(7).fill(3));for(let i=1;i<=6;i++){
      const label=(await cell(i,1).locator('code').textContent()).replace(/\u200b/g,'')
      assert.equal(label,'a'+'\\'.repeat(i-1)+'|b','code logical value at slash count '+i)
      assert.equal(await cell(i,2).innerText(),String(i+89)+(i===6?suffix:''))
    }}
    await inspect()
    // Round-trip unchanged syntax through all three modes without consenting
    // to conversion. Structural escapes must not grow on repeated mounts.
    for(let i=0;i<2;i++){
      await switchMode('wys')
      // WYS already has a guard for multiple literal slashes. Do not
      // opt into lossy WYS conversion while testing this targeted IR change.
      assert.ok(await f.locator('#guard').isVisible(),'WYS must guard existing multi-slash normalization')
      await switchMode('split');assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),body(c.id))
      await switchMode('ir');await guard();await inspect()
    }
    await select(6,2);await p.keyboard.press('End');await p.keyboard.type('Z');await stable()
    await endCase(text=>{const lines=text.split('\n').filter(line=>/\| P[1-6]\s*\|/.test(line));assert.equal(lines.length,6);for(let i=0;i<6;i++)assert.ok(lines[i].includes(code+'a'+'\\'.repeat(i+1)+'|b'+code));assert.match(lines[5],/95Z/)})
    await switchMode('ir');await guard();await inspect('Z')
    await select(6,2);await p.keyboard.press('End');await p.keyboard.type('Y');await stable();await inspect('ZY')
    await endCase(text=>{const lines=text.split('\n').filter(line=>/\| P[1-6]\s*\|/.test(line));assert.equal(lines.length,6);for(let i=0;i<6;i++)assert.ok(lines[i].includes(code+'a'+'\\'.repeat(i+1)+'|b'+code));assert.match(lines[5],/95ZY/)})
    step('six escaped-pipe combinations preserve all logical cells; two real saves and three-mode reopens do not accumulate escapes',6)
   }else{
    const area=f.locator('textarea.vditor-sv:visible');const original=await area.inputValue();assert.equal(original,body(c.id))
    const offset=original.indexOf('42')
    // Exact selection and input on the real native textarea; no clipboard mutation.
    await area.click();await area.evaluate((el,i)=>el.setSelectionRange(i,i+2),offset);await p.keyboard.insertText('52')
    await stable();const changed=await area.inputValue();assert.equal(changed,original.replace('42','52'))
    await p.keyboard.press('Control+z');await stable();assert.equal(await area.inputValue(),original)
    await p.keyboard.press('Control+y');await stable();assert.equal(await area.inputValue(),changed)
    step('split write + undo + redo exact source',changed.slice(offset-12,offset+12))
    await endCase(text=>assert.equal(text,changed),'split')
   }
  }catch(e){failures.push({case:c.id,error:String(e.message)});if(shots)await p.screenshot({path:path.join(shots,c.id+'-failed.png')}).catch(()=>{});console.log('FAIL',c.id,e.message)}
  finally{await ctx.close();ctx=null}
 }
 assert.ok((await readFile(npath)).equals(neighbors))
 console.log(JSON.stringify({builtRoot:build,port:cfg.server.port,results,writes,failures,pageErrors,external},null,2))
 if(shots)await writeFile(path.join(shots,'r03-report.json'),JSON.stringify({builtRoot:build,port:cfg.server.port,results,writes,failures,pageErrors,external},null,2))
 assert.deepEqual(failures,[]);assert.deepEqual(pageErrors,[]);assert.deepEqual(external,[])
}finally{
 await ctx?.close();await browser?.close();await svc?.close()
 const r=await realpath(fixture);if(path.dirname(r)!==tmpRoot||!path.basename(r).startsWith('LocalMD-R03-tables-'))throw Error('fixture cleanup boundary')
 await rm(r,{recursive:true,force:true,maxRetries:2})
}
