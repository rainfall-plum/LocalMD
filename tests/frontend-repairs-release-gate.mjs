// Real frontend regression acceptance. This wrapper is a single mandatory
// verify:release leaf. It must run all three suites unfiltered and fail closed.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,writeFileSync,realpathSync,lstatSync,rmSync,openSync,closeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'

export const frontendEntries=Object.freeze([
  ['frontend-unified-report.browser.mjs','QA_EVIDENCE',26],
  ['frontend-ui-four.browser.mjs','LOCALMD_FOUR_UI_REPORT',51],
  ['toc-command-save.browser.mjs','QA_TOC_ORDER_EVIDENCE',9],
].map(Object.freeze))
export function frontendReleaseEnvironment(base,entry,out,dir){
  // No inherited case selectors, baseline/report paths, external browsers,
  // browser transport options or user Node preloads. This is not a
  // diagnostic-run alias; all artifacts go under the wrapper's unique root.
  assert(frontendEntries.includes(entry))
  assert(path.isAbsolute(dir)&&path.isAbsolute(out)&&path.dirname(out)===dir)
  const env=Object.fromEntries(Object.entries(base).filter(([key])=>!(/^(QA_|LOCALMD_|STRUCTURED_|PLAYWRIGHT_|PW_|BROWSER_)/i.test(key)||/^(NODE_OPTIONS|NODE_PATH|TEMP|TMP|TMPDIR)$/i.test(key))))
  Object.assign(env,{TEMP:dir,TMP:dir,TMPDIR:dir,[entry[1]]:out})
  return env
}
const sha=x=>createHash('sha256').update(x).digest('hex')
const digest=x=>typeof x==='string'&&/^[a-f\d]{64}$/i.test(x)
const text=x=>typeof x==='string'&&x.length>0
const canonical=x=>x.replaceAll('\r\n','\n').replace(/^\ufeff/,'').trimEnd()
const port=x=>Number.isInteger(x)&&x>0&&x<=65535&&x!==17680&&x!==18680
function common(r){
  assert(!r.fatal&&!r.failure&&!r.error)
  assert.deepEqual(r.errors,[]);assert.deepEqual(r.external,[])
  assert(/^\d+\.\d+\.\d+\.\d+$/.test(r.chrome))
  assert(port(r.port));assert.deepEqual(r.cleanup,{closed:true,portReleased:true})
  assert(text(r.syntheticDirectory))
}
function receipt(w,expected){
  assert.equal(w.method,'PUT');assert(/^\/api\/docs\/[^/]+\/content$/.test(w.path))
  assert(Number.isSafeInteger(w.at)&&w.at>0)
  assert.equal(w.status,200);assert.equal(w.text,expected);assert(Number.isInteger(w.editSeq)&&w.editSeq>=0)
}
function fixtureRows(rows,expect){
  assert.deepEqual(rows.map(x=>x.name),expect.map(x=>x[0]))
  for(const [i,[name,value]] of expect.entries()){
    const row=rows[i];assert.equal(row.name,name);assert(digest(row.sha));assert(Number.isSafeInteger(row.bytes)&&row.bytes>0)
    if(value!==null){assert.equal(row.sha,sha(value));assert.equal(row.bytes,Buffer.byteLength(value))}
  }
}
export const coreRows=Object.freeze([
 ['001','sv',false],['002-ir','ir',false],['002-wysiwyg','wysiwyg',false],['004','wysiwyg',true],
 ['005-wysiwyg','wysiwyg',true],['005-ir','ir',true],['006','ir',false],['006-typed','ir',true],['006-combined','ir',true],
 ['010','sv',false],['011','wysiwyg',true],['012-wysiwyg','wysiwyg',false],['012-ir','ir',false],['012-edit-wysiwyg','sv',true],
 ['012-edit-ir','sv',true],['013','ir',false],['013-partial','ir',true],['014','sv',true],['015-ir','ir',false],['015-sv','sv',false],
 ['017','wysiwyg',false],['018','wysiwyg',true],['019','wysiwyg',true],['020-wysiwyg','wysiwyg',false],['020-ir','ir',false],['021','wysiwyg',false],
].map(Object.freeze))
function verifyCore(r){
  common(r)
  assert.deepEqual(r.cases.map(c=>[c.id,c.mode,c.saved===true]),coreRows)
  for(const c of r.cases){
    assert.equal(c.status,'PASS');assert(!c.error);assert(text(c.original)&&text(c.disk))
    if(c.saved){
      const p=c.saveProof;assert(text(p.want)&&text(p.disk)&&text(p.reopened))
      assert.equal(c.disk,p.disk);assert.equal(canonical(p.want),canonical(p.disk));assert.equal(canonical(p.reopened),canonical(p.disk))
      assert.equal(c.writes.length,1);receipt(c.writes[0],p.disk)
    }else{
      assert.equal(c.disk,c.original);assert.deepEqual(c.writes,[]);assert.equal(c.saveProof,undefined)
    }
  }
  assert.deepEqual(r.writes,r.cases.flatMap(c=>c.writes))
  fixtureRows(r.fixtureFiles,[['Lobby.md','# Lobby\n'],['sample.png',null],...r.cases.map(c=>['QA-'+c.id+'.md',c.disk])])
  const toc=r.cases.find(c=>c.id==='010'),h=toc.history
  assert.equal(h.original,toc.original);assert.equal(h.original,'# Heading\n\nBody\n');assert.equal(canonical(h.changed),'# HeadingX\n\nBody')
  assert(h.generated.includes('<!-- localmd:toc:start -->')&&h.generated.includes('[HeadingX](#headingx)')&&h.generated.includes('<!-- localmd:toc:end -->'))
  assert.equal(canonical(h.redo),canonical(h.generated))
  const table=r.cases.find(c=>c.id==='011'),b=table.blocked
  assert(/\|\s*OneX\s*\|\s*Two\s*\|/.test(table.disk)&&/\|\s*Three\s*\|\s*Four\s*\|/.test(table.disk))
  assert.deepEqual(b.original,[['A','B'],['One','Two'],['Three','Four']]);assert.deepEqual(b.after,b.original)
  assert.equal(b.rows,'3');assert.equal(b.columns,'2');assert(/行或列包含正文，已保留数据/.test(b.rowNotice)&&/行或列包含正文，已保留数据/.test(b.columnNotice))
}
const paints=label=>['unfinished frame cannot capture focus','pending frame paint','final theme'].map(x=>'003 '+label+' '+x)
const diagrams=mode=>['notice and unmodified source','ordinary code unaffected'].map(x=>'009 '+mode+' '+x)
const jumps=['first→definition','different→definition','repetition→definition','definition→first','definition→second inside fold','other→matching reference','non-footnote link still resolves explicit heading with same fragment','ordinary heading']
const foot=mode=>['no author id restored',...jumps.slice(0,6),...(mode==='reader'?['links do not grant editing']:[]),...jumps.slice(6),'unknown ordinary heading'].map(x=>'008 '+mode+' '+x)
export const uiLabels=Object.freeze([
 ...paints('dark initial'),...paints('dark switch'),...paints('dark close'),
 '007 [ syntax','007 ( syntax','007 (x+)+ complex','007 valid recovery','007 )middle(?:end wholeSyntax',
 ...diagrams('wysiwyg'),...diagrams('ir'),...diagrams('sv'),...foot('split'),'008+009 split source unchanged',
 ...diagrams('reader'),...foot('reader'),'008 new document uses its local targets',...paints('light reload'),
 '009 source edits survive save and reload without persisting the label','fixture on-disk notes unchanged','offline, no page error'
])
function verifyUI(r){
  common(r);assert.deepEqual(r.groups.map(g=>g.label),uiLabels)
  for(const g of r.groups){
    assert.equal(g.ok,true);const d=g.detail
    if(g.label.endsWith('pending frame paint')){
      assert.equal(d.length,3);assert(d.every(x=>Number.isInteger(x)&&x>=0&&x<=255))
      assert(g.label.includes('light reload')?Math.min(...d)>225:Math.max(...d)<75)
    }
    if(g.label.startsWith('007 ')){
      if(g.label==='007 valid recovery'){assert.equal(d.status,200);assert(Number.isInteger(d.hits)&&d.hits>0)}
      else{assert.equal(d.status,400);assert((g.label.endsWith('complex')?/复杂/:/无效|语法/).test(d.message))}
    }
    if(g.label.endsWith('notice and unmodified source')){
      assert(/离线.*未渲染|未渲染.*离线/.test(d.label));assert.equal(d.rendered,false);assert.notEqual(d.display,'none');assert(text(d.display))
      assert.equal(d.source.trim(),'flowchart LR\n  A --> B')
    }
    if(jumps.some(x=>g.label==='008 reader '+x||g.label==='008 split '+x))assert.deepEqual(d,{identical:true,visible:true,href:''})
    if(g.label==='offline, no page error')assert.deepEqual(d,{errors:[],external:[]})
  }
  const next='```mermaid\nflowchart LR\n  NodeA --> NodeC\n```\n'
  assert.deepEqual(r.saveProof,{want:next,disk:next,reopened:next})
  assert.equal(r.writes.length,1);receipt(r.writes[0],next)
  fixtureRows(r.fixtureFiles,[['Alpha.md',null],['Beta.md','# QA Beta\n\nDelta[^extra].\n\n[^extra]: Distinct definition.\n'],['RoundTrip.md',next]])
}
export const tocIds=Object.freeze(['complete','immediate-clean','immediate-dirty','immediate-duplicate','reject','switch','external','readonly','auto-no-manual'])
const tocOriginal='# Charlie\n\n## 章节\n\n中文收藏内容\n'
const tocExternal='# External replacement\n\nDO NOT OVERWRITE\n'
const tocSource=title=>'# '+title+'\n\n<!-- localmd:toc:start -->\n\n- ['+title+'](#'+title.toLowerCase()+')\n  - [章节](#章节)\n\n<!-- localmd:toc:end -->\n\n\n## 章节\n\n中文收藏内容\n'
function verifyTOC(r){
  assert.deepEqual(r.runs.map(x=>x.id),tocIds)
  for(const [i,x] of r.runs.entries()){
    common(x);assert.equal(x.result,'PASS')
    const dirty=x.id==='immediate-dirty',title=dirty?'CharlieX':'Charlie',before=dirty?tocOriginal.replace('# Charlie','# CharlieX'):tocOriginal
    const expected=tocSource(title)
    assert.equal(x.original,tocOriginal);assert.equal(x.before,before);assert.equal(x.expected,expected)
    const find=fn=>x.events.find(fn),key=x.events.filter(e=>e.type==='save-key')
    assert.equal(key.length,x.id==='auto-no-manual'?0:x.id==='immediate-duplicate'?2:1);assert(key.every(e=>e.trusted===true))
    const request=find(e=>e.type==='post-checkpoint'&&e.side==='host'&&e.ok===undefined),click=find(e=>e.type==='real-toc-click')
    const release=find(e=>e.type==='checkpoint-release')
    const state=find(e=>e.type==='post-state'&&e.side==='host'&&e.value===expected&&e.toc?.before===before&&e.toc?.next===expected&&e.toc?.domain===e.domain&&e.toc?.seq===e.seq)
    if(x.id==='readonly'){assert(!click&&!request);assert.equal(x.blocked,'readonly-disabled')}
    else{
      assert(click&&request&&text(request.id)&&click.at<=request.at)
      if(x.id!=='switch')assert(find(e=>e.type==='post-checkpoint'&&e.side==='frame'&&e.id===request.id&&e.ok===true))
      if(i>0&&x.id!=='switch'){
        assert(release&&release.id===request.id&&release.ok===(x.id!=='reject'))
        if(key.length)assert(key.every(e=>request.at<=e.at&&e.at<release.at))
      }
    }
    if(i<4||x.id==='auto-no-manual'){
      assert(state&&state.editable===true&&text(state.domain)&&state.seq===(dirty?2:1))
      if(release)assert(state.at>=release.at)
    }else assert(!find(e=>e.type==='post-state'&&e.toc?.next===expected))
    if(i<4){
      assert.equal(x.writes.length,1);receipt(x.writes[0],expected)
      assert.equal(x.writes[0].editSeq,state.seq);assert(x.writes[0].at>=state.at&&x.writes[0].at>=key.at(-1).at)
      assert.equal(x.disk,expected);assert.equal(x.reopened,expected);assert.equal(x.undo,before);assert.equal(x.redo,expected)
      assert.equal(x.blocked,undefined)
    }else{
      assert.deepEqual(x.writes,[]);assert.equal(x.disk,x.id==='external'?tocExternal:tocOriginal)
      if(x.id==='reject'){assert.equal(x.blocked,'checkpoint-rejected');assert.equal(release.fixtureRejected,true)}
      if(x.id==='switch'){assert(/尚未确认编辑区最新内容|活动文档或编辑权限已变化/.test(x.blocked));assert(release||find(e=>e.type==='editor-frame-detached'&&e.at>=request.at))}
      if(x.id==='external'){assert.equal(x.blocked,'external-authority-changed');assert(new Set(x.events.filter(e=>e.type==='post-state'&&e.mode==='sv'&&text(e.domain)).map(e=>e.domain)).size>=2)}
      if(x.id==='auto-no-manual')assert.equal(x.blocked,'auto-awaits-manual-save')
    }
    fixtureRows(x.fixtureFiles,[['Alpha.md','# Alpha\n\n[去章节](nested/deep/Charlie.md#章节)\n'],[path.join('nested','deep','Charlie.md'),x.disk]])
  }
}
export function verifyFrontendReport(file,r,editor){
  assert(digest(editor));assert.equal(r.editor,editor)
  if(file===frontendEntries[0][0])verifyCore(r)
  else if(file===frontendEntries[1][0])verifyUI(r)
  else if(file===frontendEntries[2][0])verifyTOC(r)
  else assert.fail('unknown frontend report: '+file)
}
const project=fileURLToPath(new URL('../',import.meta.url))
function run(){
  assert.equal(process.argv.length,2,'release gate accepts no arguments or case filters')
  const parent=realpathSync(tmpdir()),dir=mkdtempSync(path.join(parent,'localmd-frontend-release-'))
  assert.equal(realpathSync(dir),dir);assert.equal(path.dirname(dir),parent)
  const editor=sha(readFileSync(path.join(project,'dist','web','editor.html'))),summary={editor,entries:[]}
  console.log('Frontend repair release evidence:',dir)
  const usedDirs=new Set()
  for(const entry of frontendEntries){
    const [file,,count]=entry,out=path.join(dir,file+'.json'),log=path.join(dir,file+'.log')
    console.log('Frontend release entry:',file)
    const fd=openSync(log,'wx');let result
    try{result=spawnSync(process.execPath,[path.join(project,'tests',file)],{cwd:project,stdio:['ignore',fd,fd],env:frontendReleaseEnvironment(process.env,entry,out,dir),windowsHide:true})}finally{closeSync(fd)}
    // Capture even a setup-time exception or missing JSON without relying
    // on a caller's terminal scrollback. Only this run's log is replayed.
    process.stdout.write(readFileSync(log))
    if(result.error||result.status!==0){const failure={file,status:result.status,signal:result.signal,error:result.error?.message};writeFileSync(path.join(dir,'failure.json'),JSON.stringify(failure,null,2)+'\n',{flag:'wx'});console.error('Frontend release entry failed:',file,result.error??result.signal??result.status,dir);return 1}
    try{
      const stat=lstatSync(out);assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.size>0);assert.equal(realpathSync(out),out)
      const data=readFileSync(out),r=JSON.parse(data)
      verifyFrontendReport(file,r,editor)
      for(const fixture of (r.runs??[r]).map(x=>x.syntheticDirectory)){
        assert.equal(path.dirname(fixture),dir);assert.equal(realpathSync(fixture),fixture);assert(!lstatSync(fixture).isSymbolicLink());assert(!usedDirs.has(fixture));usedDirs.add(fixture)
      }
      summary.entries.push({file,count,sha256:sha(data)})
    }catch(error){writeFileSync(path.join(dir,'failure.json'),JSON.stringify({file,error:String(error.stack||error)},null,2)+'\n',{flag:'wx'});console.error('Frontend release report invalid:',file,dir,error);return 1}
  }
  summary.passed=summary.entries.reduce((sum,x)=>sum+x.count,0);assert.equal(summary.passed,86)
  writeFileSync(path.join(dir,'summary.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx'})
  console.log('Frontend repair release passed:',JSON.stringify(summary))
  if(process.env.LOCALMD_KEEP_FRONTEND_EVIDENCE==='1')console.log('Frontend repair evidence retained:',dir)
  else{
    // Only the exact directory created by this run is removed. Never follow
    // a caller-provided output path or a substituted fixture symlink.
    assert.equal(realpathSync(dir),dir);assert.equal(path.dirname(dir),parent);assert(path.basename(dir).startsWith('localmd-frontend-release-'));assert(!lstatSync(dir).isSymbolicLink())
    rmSync(dir,{recursive:true,force:true,maxRetries:3})
  }
  return 0
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))process.exitCode=run()
