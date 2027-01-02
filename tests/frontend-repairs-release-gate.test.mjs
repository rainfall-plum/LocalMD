import {test} from 'vitest'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import path from 'node:path'
import {frontendEntries,frontendReleaseEnvironment,verifyFrontendReport,coreRows,uiLabels,tocIds} from './frontend-repairs-release-gate.mjs'

const {scripts}=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'))
const digest=x=>createHash('sha256').update(x).digest('hex')
function expand(name,seen=[]){
  assert(!seen.includes(name));assert.equal(typeof scripts[name],'string')
  return scripts[name].split(/\s*&&\s*/).flatMap(command=>{
    assert(command&&!/[;&|\r\n]/.test(command));const alias=/^npm run ([\w:-]+)$/.exec(command)
    return alias||command==='npm test'?expand(alias?.[1]??'test',[...seen,name]):[command]
  })
}
test('frontend release gate remains last; all 175 original leaves keep order with clipboard/list, block-editing and selection/performance regressions',()=>{
  const leaves=expand('verify:release'),entry='node tests/frontend-repairs-release-gate.mjs'
  const newLeaves=['node tests/mixed-image-paste.browser.mjs','node tests/rendered-image-copy.browser.mjs','node tests/nested-marker-mutations.browser.mjs','node tests/mixed-clipboard-native.browser.mjs']
  const blockLeaves=['node tests/block-controls.browser.mjs','node tests/native-multiblock-drag.browser.mjs','node tests/block-drag-geometry.browser.mjs','node tests/block-drag-ghost.browser.mjs','node tests/block-drag-layout.browser.mjs','node tests/block-drag-vertical.browser.mjs','node tests/block-rich-structural-move.browser.mjs','node tests/block-fold-move.browser.mjs','node tests/block-slash.browser.mjs','node tests/block-gap-proof-check.mjs','node tests/block-gap-normalization.browser.mjs','node tests/block-portable-host.browser.mjs','node tests/portable-copy.browser.mjs','node tests/block-draft-grip.browser.mjs','node tests/block-drag-transfer.browser.mjs']
  // Preserve the post-175 additions explicitly; neither rewrite nor weaken the original release hashes.
  const densityLeaves=["node tests/document-density.browser.mjs","node tests/document-density-settings.browser.mjs","node tests/document-density-menu.browser.mjs","node tests/document-density-hover.browser.mjs"]
  const interactionLeaves=["node tests/code-block-tools.browser.mjs","node tests/code-tools-pointer-budget.browser.mjs","node tests/document-edit-protection.browser.mjs","node tests/code-header-language.browser.mjs","node tests/table-column-widths.browser.mjs","node tests/table-header-wrap.browser.mjs","node tests/table-cell-wrap.browser.mjs"]
  const selectionLeaves=["node tests/auto-context-panel.browser.mjs","node tests/selection-conversions.browser.mjs","node tests/selection-toolbar-setting.browser.mjs","node tests/selection-scroll-follow.browser.mjs","node tests/selection-toolbar-grid.browser.mjs","node tests/selection-panel-collision.browser.mjs","node tests/selection-projection-alignment.browser.mjs","node tests/selection-toolbar-persistence.browser.mjs","node tests/selection-toolbar-clear.browser.mjs","node tests/selection-editor-perf.browser.mjs","node tests/selection-format-paint.browser.mjs","node tests/selection-deferred-ready.browser.mjs","node tests/selection-type-hover.browser.mjs"]
  assert.equal(leaves.length,219)
  assert.equal(new Set(leaves).size,leaves.length,'duplicate direct release command')
  for(const added of [...densityLeaves,...interactionLeaves,...selectionLeaves])assert.equal(leaves.filter(x=>x===added).length,1)
  assert.deepEqual(expand("test:document-density"),densityLeaves)
  assert.equal(leaves.indexOf(densityLeaves[1]),leaves.indexOf(densityLeaves[0])+1)
  assert.equal(leaves.indexOf(densityLeaves[2]),leaves.indexOf(densityLeaves[1])+1)
  assert.equal(leaves.indexOf(densityLeaves[3]),leaves.indexOf(densityLeaves[2])+1)
  assert.deepEqual(expand("test:four-interactions"),interactionLeaves)
  assert.deepEqual(expand("test:selection-interactions"),selectionLeaves)
  assert.equal(leaves.indexOf(selectionLeaves[0]),leaves.indexOf(interactionLeaves.at(-1))+1)
  const previousLeaves=leaves.filter(x=>!blockLeaves.includes(x)&&!densityLeaves.includes(x)&&!interactionLeaves.includes(x)&&!selectionLeaves.includes(x))
  assert.equal(previousLeaves.length,180)
  assert.equal(digest(JSON.stringify(previousLeaves.filter(x=>x!=='node tests/mixed-clipboard-native.browser.mjs'))),'3b8129a9b07873b5f3b928d947e705346695dc9c002857fd127b04d0fc911b04')
  for(const added of [...newLeaves,...blockLeaves])assert.equal(leaves.filter(x=>x===added).length,1)
  const blockStart=leaves.indexOf(blockLeaves[0])
  assert.equal(leaves[blockStart-1],'node tests/s6-ime-external-history.browser.mjs')
  assert.deepEqual(leaves.slice(blockStart,blockStart+blockLeaves.length),blockLeaves)
  assert.deepEqual(expand('test:block-editor'),blockLeaves)
  assert.equal(leaves.at(-1),entry)
  assert.equal(leaves.filter(x=>x===entry).length,1)
  assert.equal(digest(JSON.stringify(previousLeaves.slice(0,-1).filter(x=>!newLeaves.includes(x)))),'7bfa643abcd011ff817fbd369c1503900ccfee05d8e0ea1232fe32719f54bbaf')
  assert.equal(expand('build').length,3);assert.equal(previousLeaves.length-expand('build').length+1,178);assert.equal(leaves.length-expand('build').length+1,217)
  assert.equal(scripts['test:frontend-repairs'],entry)
  assert.deepEqual(frontendEntries,[
    ['frontend-unified-report.browser.mjs','QA_EVIDENCE',26],
    ['frontend-ui-four.browser.mjs','LOCALMD_FOUR_UI_REPORT',51],
    ['toc-command-save.browser.mjs','QA_TOC_ORDER_EVIDENCE',9],
  ])
})
test('every child gets a distinct own report; inherited filters, report paths, browser and preload selectors are discarded',()=>{
  const dir=path.resolve('temporary-in-memory-example')
  const hostile={QA_CASES:'001',qa_toc_cases:'complete',QA_EVIDENCE:'loaded.json',QA_TOC_ORDER_EVIDENCE:'old.json',
    LOCALMD_FOUR_UI_REPORT:'other.json',LOCALMD_CONFIG:'real-notes.yaml',LOCALMD_BROWSER_EXECUTABLE:'user-browser',
    QA_COMMIT:'wrong',PLAYWRIGHT_BROWSERS_PATH:'outside',BROWSER_CHANNEL:'msedge',NODE_OPTIONS:'--require injected',
    Tmp:'real-temp',TMPDIR:'other-temp',SystemRoot:'keep',LOCALMD_KEEP_FRONTEND_EVIDENCE:'1'}
  for(const entry of frontendEntries){
    const out=path.join(dir,entry[0]+'.json'),env=frontendReleaseEnvironment(hostile,entry,out,dir)
    assert.deepEqual(env,{SystemRoot:'keep',TEMP:dir,TMP:dir,TMPDIR:dir,[entry[1]]:out})
  }
  assert.throws(()=>frontendReleaseEnvironment(hostile,frontendEntries[0],path.resolve('elsewhere.json'),dir))
  assert.throws(()=>frontendReleaseEnvironment(hostile,['unexpected','QA_EVIDENCE',1],path.join(dir,'fake.json'),dir))
})
const editor='a'.repeat(64),base=()=>({errors:[],external:[],chrome:'159.0.8154.113',port:49152,cleanup:{closed:true,portReleased:true},syntheticDirectory:'synthetic'})
const file=(name,value)=>({name,sha:digest(value),bytes:Buffer.byteLength(value)})
const put=(text,at=5,editSeq=1)=>({text,at,editSeq,status:200,method:'PUT',path:'/api/docs/fixture/content'})
const cleanTOC='# Charlie\n\n## 章节\n\n中文收藏内容\n'
const changedTOC=title=>'# '+title+'\n\n<!-- localmd:toc:start -->\n\n- ['+title+'](#'+title.toLowerCase()+')\n  - [章节](#章节)\n\n<!-- localmd:toc:end -->\n\n\n## 章节\n\n中文收藏内容\n'
function coreProof(){
  const cases=coreRows.map(([id,mode,saved])=>{
    const x={id,mode,status:'PASS',original:'body\n',disk:saved?'changed\n':'body\n',writes:[]}
    if(saved){x.saved=true;x.saveProof={want:x.disk,disk:x.disk,reopened:x.disk};x.writes=[put(x.disk)]}
    if(id==='010'){x.original=x.disk='# Heading\n\nBody\n';x.history={original:'# Heading\n\nBody\n',changed:'# HeadingX\n\nBody\n',generated:'# HeadingX\n\n<!-- localmd:toc:start -->\n\n- [HeadingX](#headingx)\n\n<!-- localmd:toc:end -->\n\nBody\n'};x.history.redo=x.history.generated}
    if(id==='011'){x.disk='| A | B |\n| --- | --- |\n| OneX | Two |\n| Three | Four |\n';x.saveProof={want:x.disk,disk:x.disk,reopened:x.disk};x.writes=[put(x.disk)];const original=[['A','B'],['One','Two'],['Three','Four']];x.blocked={original,after:structuredClone(original),rows:'3',columns:'2',rowNotice:'行或列包含正文，已保留数据',columnNotice:'行或列包含正文，已保留数据'}}
    return x
  })
  return {...base(),editor,cases,writes:cases.flatMap(c=>c.writes),fixtureFiles:[file('Lobby.md','# Lobby\n'),file('sample.png','png'),...cases.map(c=>file('QA-'+c.id+'.md',c.disk))]}
}
function uiProof(){
  const groups=uiLabels.map(label=>{
    const g={label,ok:true}
    if(label.endsWith('pending frame paint'))g.detail=label.includes('light reload')?[255,255,255]:[32,32,30]
    else if(label.startsWith('007 '))g.detail=label==='007 valid recovery'?{status:200,hits:1}:{status:400,message:label.endsWith('complex')?'表达式过于复杂。':'无效的正则表达式。'}
    else if(label.endsWith('notice and unmodified source'))g.detail={label:'离线未渲染',source:'flowchart LR\n  A --> B\n',display:'block',rendered:false}
    else if(/^008 (split|reader) (first→|different→|repetition→|definition→|other→|non-footnote link|ordinary heading)/.test(label))g.detail={identical:true,visible:true,href:''}
    else if(label==='offline, no page error')g.detail={errors:[],external:[]}
    return g
  })
  const next='```mermaid\nflowchart LR\n  NodeA --> NodeC\n```\n'
  return {...base(),editor,groups,writes:[put(next)],saveProof:{want:next,disk:next,reopened:next},fixtureFiles:[file('Alpha.md','example'),file('Beta.md','# QA Beta\n\nDelta[^extra].\n\n[^extra]: Distinct definition.\n'),file('RoundTrip.md',next)]}
}
function tocProof(){
  const runs=tocIds.map((id,i)=>{
    const dirty=id==='immediate-dirty',title=dirty?'CharlieX':'Charlie',seq=dirty?2:1,before=dirty?cleanTOC.replace('# Charlie','# CharlieX'):cleanTOC,expected=changedTOC(title),domain='authority'
    const x={...base(),id,result:'PASS',original:cleanTOC,before,expected,events:[],writes:[],disk:cleanTOC}
    const add=e=>x.events.push(e)
    if(id!=='readonly'){
      add({type:'real-toc-click',at:1});add({type:'post-checkpoint',side:'host',id:'same',at:2});add({type:'post-checkpoint',side:'frame',id:'same',at:2,ok:true})
      if(i>0&&id!=='switch')add({type:'checkpoint-release',id:'same',ok:id!=='reject',fixtureRejected:id==='reject',at:4})
      if(i<4||id==='auto-no-manual')add({type:'post-state',side:'host',value:expected,seq,domain,editable:true,at:i?5:2,toc:{before,next:expected,seq,domain}})
    }
    if(id!=='auto-no-manual')add({type:'save-key',trusted:true,at:3})
    if(id==='immediate-duplicate')add({type:'save-key',trusted:true,at:3})
    if(i<4){x.writes=[put(expected,6,seq)];x.disk=expected;x.reopened=expected;x.undo=before;x.redo=expected}
    if(id==='reject')x.blocked='checkpoint-rejected'
    if(id==='switch'){x.blocked='活动文档或编辑权限已变化';add({type:'editor-frame-detached',at:4})}
    if(id==='external'){x.blocked='external-authority-changed';x.disk='# External replacement\n\nDO NOT OVERWRITE\n';for(const domain of ['old','new'])add({type:'post-state',mode:'sv',domain})}
    if(id==='readonly')x.blocked='readonly-disabled'
    if(id==='auto-no-manual')x.blocked='auto-awaits-manual-save'
    x.fixtureFiles=[file('Alpha.md','# Alpha\n\n[去章节](nested/deep/Charlie.md#章节)\n'),file(path.join('nested','deep','Charlie.md'),x.disk)]
    return x
  })
  return {editor,runs}
}
function invalid(entry,make,mutations){
  verifyFrontendReport(entry,make(),editor)
  for(const mutate of mutations){const r=make();mutate(r);assert.throws(()=>verifyFrontendReport(entry,r,editor),String(mutate))}
}
test('core gate rejects missing/duplicated cases, fake PASS, incorrect writes, disk or reload, or loss of table and TOC evidence',()=>{
  invalid(frontendEntries[0][0],coreProof,[
    x=>x.cases.pop(),x=>x.cases[1].id=x.cases[0].id,x=>x.cases[0].mode='ir',x=>x.cases[0].status='FAIL',
    x=>delete x.cases[3].saveProof,x=>x.cases[3].saveProof.reopened='lost',x=>x.cases[3].disk='lost',
    x=>x.cases[3].writes[0].status=202,x=>x.cases[3].writes[0].path='/api/docs/fixture/restore',
    x=>x.cases[0].writes.push(put('unexpected')),x=>x.writes.push(put('unexpected')),x=>x.fixtureFiles.pop(),
    x=>x.fixtureFiles[2].sha='b'.repeat(64),x=>x.cases.find(c=>c.id==='011').blocked.after.pop(),
    x=>x.cases.find(c=>c.id==='011').blocked.columnNotice='?',x=>delete x.cases.find(c=>c.id==='010').history,
    x=>x.errors.push('pageerror'),x=>x.external.push('https://example.invalid'),x=>x.cleanup.portReleased=false,x=>x.editor='b'.repeat(64),
  ])
})
test('UI gate rejects incomplete group lists, wrong real pixel/regex/footnote/Mermaid results or fake save success',()=>{
  const group=(r,label)=>r.groups.find(g=>g.label===label)
  invalid(frontendEntries[1][0],uiProof,[
    x=>x.groups.pop(),x=>x.groups[1].label=x.groups[0].label,x=>x.groups[0].ok=false,
    x=>group(x,'003 dark initial pending frame paint').detail=[255,255,255],x=>group(x,'007 ( syntax').detail.message='表达式过于复杂。',
    x=>group(x,'007 valid recovery').detail.hits=0,x=>group(x,'008 reader definition→second inside fold').detail.identical=false,
    x=>group(x,'009 ir notice and unmodified source').detail.rendered=true,x=>group(x,'009 sv notice and unmodified source').detail.source='tampered',
    x=>delete x.saveProof,x=>x.saveProof.reopened='lost',x=>x.writes[0].status=403,x=>x.writes.push(put('unexpected')),
    x=>x.fixtureFiles[2].bytes++,x=>x.external.push('outside'),x=>x.errors.push('error'),x=>x.cleanup.closed=false,
  ])
})
test('TOC gate requires every positive/negative command, matching real checkpoint, trusted manual save, disk/reopen and cancellation evidence',()=>{
  const row=(r,id)=>r.runs.find(x=>x.id===id),event=(r,id,type)=>row(r,id).events.find(e=>e.type===type)
  invalid(frontendEntries[2][0],tocProof,[
    x=>x.runs.pop(),x=>x.runs[1].id=x.runs[0].id,x=>x.runs[0].result='FAIL',
    x=>row(x,'complete').reopened='lost',x=>row(x,'immediate-dirty').undo=cleanTOC,x=>row(x,'immediate-clean').disk=cleanTOC,
    x=>event(x,'immediate-clean','checkpoint-release').id='another',x=>event(x,'immediate-clean','save-key').trusted=false,
    x=>event(x,'immediate-clean','save-key').at=5,x=>event(x,'immediate-clean','post-state').toc.seq=2,
    x=>row(x,'immediate-duplicate').events.pop(),x=>row(x,'immediate-duplicate').writes.push(put('unexpected')),
    x=>row(x,'reject').writes.push(put('forbidden')),x=>event(x,'reject','checkpoint-release').ok=true,
    x=>row(x,'switch').blocked='unknown',x=>row(x,'external').events.pop(),x=>row(x,'readonly').blocked='unknown',
    x=>row(x,'auto-no-manual').writes.push(put('forbidden')),x=>row(x,'auto-no-manual').events.push({type:'save-key',trusted:true,at:3}),
    x=>row(x,'external').fixtureFiles[1].sha='b'.repeat(64),x=>row(x,'complete').cleanup.portReleased=false,
    x=>row(x,'readonly').errors.push('page error'),x=>row(x,'switch').external.push('external'),
  ])
  for(const [entry] of frontendEntries)assert.throws(()=>verifyFrontendReport(entry,{editor,cases:[],groups:[],runs:[],passed:true},editor))
})
