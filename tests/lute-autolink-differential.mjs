// Exact original vs build-patched Lute 1.7.6 in separate Node workers.
// All inputs are synthetic strings; this is not a browser or network workload.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads'
import {patchLuteAutolink,LUTE_AUTOLINK_VENDOR_SHA256} from '../editor/lute-autolink-patch.mjs'

const require=createRequire(import.meta.url)
const projections=['Md2HTML','Md2VditorDOM','Md2VditorIRDOM','Md2VditorSVDOM','RenderJSON']
const adjacent=['VditorDOM2Md','VditorIRDOM2Md','SpinVditorDOM','SpinVditorIRDOM','HTML2VditorDOM','HTML2VditorIRDOM']
const sha=s=>createHash('sha256').update(s).digest('hex')
const exact=(a,b)=>typeof a==='string'&&typeof b==='string'&&a===b&&Buffer.from(a).equals(Buffer.from(b))

if(!isMainThread){
  require(workerData.file)
  assert.equal(globalThis.Lute.Version,'1.7.6')
  const engines=new Map()
  function engine(profile){
    if(engines.has(profile))return engines.get(profile)
    const l=globalThis.Lute.New()
    // Mirrors Vditor setLute.ts + constants.ts and sandbox localLute's
    // SetHeadingID, with explicit option variants for negative controls.
    if(profile!=='rawDefault'){
      l.PutEmojis(workerData.emojis)
      l.SetEmojiSite('/offline/dist/images/emoji')
      l.SetHeadingAnchor(false)
      l.SetInlineMathAllowDigitAfterOpenMarker(false)
      l.SetAutoSpace(false)
      l.SetCallout(true)
      l.SetInlineMath(true)
      l.SetToC(profile==='toc')
      l.SetFootnotes(true)
      l.SetFixTermTypo(false)
      l.SetVditorCodeBlockPreview(true)
      l.SetVditorMathBlockPreview(true)
      l.SetSanitize(true)
      l.SetChineseParagraphBeginningSpace(false)
      l.SetRenderListStyle(false)
      l.SetLinkBase('')
      l.SetLinkPrefix('')
      l.SetMark(false)
      l.SetGFMAutoLink(profile!=='gfmOff')
      l.SetSup(false)
      l.SetSub(false)
      l.SetHeadingID(true)
    }
    for(const name of [...projections,...adjacent])assert.equal(typeof l[name],'function',name)
    engines.set(profile,l)
    return l
  }
  parentPort.on('message',({id,source,profile,roundtrip})=>{
    const out={}
    try{
      const l=engine(profile)
      for(const m of projections)out[m]=l[m](source)
      if(roundtrip){
        out.VditorDOM2Md=l.VditorDOM2Md(out.Md2VditorDOM)
        out.VditorIRDOM2Md=l.VditorIRDOM2Md(out.Md2VditorIRDOM)
        out.SpinVditorDOM=l.SpinVditorDOM(out.Md2VditorDOM)
        out.SpinVditorIRDOM=l.SpinVditorIRDOM(out.Md2VditorIRDOM)
        out.HTML2VditorDOM=l.HTML2VditorDOM(out.Md2HTML)
        out.HTML2VditorIRDOM=l.HTML2VditorIRDOM(out.Md2HTML)
      }
      parentPort.postMessage({id,out})
    }catch(error){parentPort.postMessage({id,out,error:String(error?.stack||error)})}
  })
}else{
  const out=process.env.LOCALMD_QA_EVIDENCE
  assert.ok(out?.endsWith('.json'),'set LOCALMD_QA_EVIDENCE to a new JSON')
  await (await fs.open(out,'wx')).close()
  const vendor=require.resolve('vditor/dist/js/lute/lute.min.js')
  const raw=await fs.readFile(vendor,'utf8'),patched=patchLuteAutolink(raw)
  assert.equal(sha(raw),LUTE_AUTOLINK_VENDOR_SHA256)
  assert.notEqual(sha(patched),sha(raw))
  assert.equal(patchLuteAutolink(raw),patched)
  assert.throws(()=>patchLuteAutolink(raw+' '),/Pinned Lute/)
  assert.throws(()=>patchLuteAutolink(patched),/Pinned Lute/)
  const pkg=JSON.parse(await fs.readFile(require.resolve('vditor/package.json'),'utf8'))
  assert.equal(pkg.version,'4.0.1')
  const options=await fs.readFile(path.join(path.dirname(require.resolve('vditor/package.json')),'src/ts/util/Options.ts'),'utf8')
  const emojis=JSON.parse(options.match(/emoji:\s*(\{[\s\S]*?\})/)[1].replace(/,\s*}/,'}'))
  const cases=[],seen=new Set()
  function add(source,group,profile='product',roundtrip=false){
    const k=profile+'\0'+source;if(seen.has(k))return false
    seen.add(k);cases.push({id:cases.length,source,group,profile,roundtrip});return true
  }
  // Directional proofs, incl. the exact miss->www success->punctuation
  // rewind->fallback and token boundaries. All addresses are string data.
  const atoms=[
    '', 'a', 'aaaaa', 'long ordinary text without colon.', 'ordinary www.example.com tail',
    'www.example.com', 'www.example.com.', '(www.example.com/path)', 'www.example.com/a(b)c))',
    'https://example.com', 'http://example.org:80/a?q=foo#bar', 'ftp://example.net/x',
    'custom://example.com/path', 'Ab123://example.net/a', 'abc+def://example.com',
    'http://', 'https:/example.com', 'www.', 'www.example', 'www.example.test', 'www.example.com:9',
    'http://example.com?x=https://example.org', 'a:b', 'a::b', ':a', 'x:y:z',
    'mail@example.com', 'mailto:user@example.org', '<http://example.com>', '<a@example.com>',
    'https://example.com/a?x=1&y=2', 'http&#58;//example.com', 'http&#x3a;//example.com',
    'http&colon;//example.com', 'http%3A//example.com', 'http\\://example.com',
    '&#119;ww.example.com', '\\www.example.com', 'https://example.org/a&amp;b;',
    'https://github.com/example/sample/issues/123', 'https://github.com/example/sample/pull/9',
    'http://example.com).', 'www.example.com/a(*b*);', 'www.example.com trailing:one',
    '中文没有冒号。', '汉字😀www.example.com。尾部', '😀👩‍💻_xx:中文', '😀abcd', '：全角冒号',
    ':heart:', ':rocket: ordinary', 'alpha：beta', 'foo bar baz', 'foobar!?!', '\u00a0normal'
  ]
  const before=['','z ','abcdefghi ','x'.repeat(20),'hello (','text before www.example.org ']
  const after=['',' z',' then plain text','))!?',' www.example.net tail',' punctuation: yes']
  for(const a of atoms)for(const b of before)for(const c of after)add(b+a+c,'boundary','product',a.includes('www')&&b==='z '&&c===' z')
  for(let i=0;i<=33;i++)for(const a of ['x','www.example.com','http://example.com','x:','z::abc','😀','foo://example.com'])add('q'.repeat(i)+a+'k'.repeat(34-i),'offset','product')
  const wrap=[
    s=>'\ufeff# '+s+'\r\n\r\nparagraph\r\n',
    s=>'## '+s+'\n\n- '+s+'\n- after\n',
    s=>'- parent\n  - '+s+'\n- [ ] '+s+'\n',
    s=>'1. '+s+'\n   1. next\n2. after\n',
    s=>'> '+s+'\n> '+s+'\n',
    s=>'inline: \x60'+s+'\x60 and '+s+'\n',
    s=>'\x60\x60\x60text\n'+s+'\n\x60\x60\x60\n'+s,
    s=>'[caption '+s+'](https://example.com) ![alt](local.png)\n'+s,
    s=>'| a | b |\n| - | - |\n| '+s.replaceAll('|','\\|')+' | end |\n',
    s=>'<!-- '+s+' -->\n\n'+s+'\n',
    s=>'**'+s+'** _'+s+'_ ~~'+s+'~~',
    s=>'[ToC]\n\n# '+s+'\n\n$$\n'+s+'\n$$\n'
  ]
  for(const a of atoms)for(const w of wrap)add(w(a),'structure','product',true)
  for(const a of atoms)for(const profile of ['rawDefault','gfmOff','toc'])add('plain '+a+'\n\n# '+a+'\n\nwww.example.org tail','config',profile,true)
  // Explicit positive reset cases: before a recognized www link with no
  // colon, trailing punctuation causes backward cursor handling.
  for(const prefix of ['ordinary ','A'.repeat(120)+' ','😀中文 ','word-word '])for(const mid of ['www.example.com/a(b)c))','www.example.org/a&x;','www.example.com.','www.example.com/a!','www.example.com:123','http://example.com/a)'])for(const tail of [' next www.example.com end',' after','; other:part'])add(prefix+mid+tail,'reset','product',true)
  let state=0x5e6c123b
  const next=()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return state>>>0}
  const pick=a=>a[next()%a.length]
  const joins=['',' ','  ','.',',',';',':','/','-','_','\n','\n\n','\\','😀']
  const randomStart=cases.length
  // Fixed seed; retain first occurrence, so counts refer to unique
  // source+configuration, not duplicated iterations.
  while(cases.length-randomStart<5000){
    let s='',count=2+next()%8
    for(let i=0;i<count;i++)s+=pick(atoms)+pick(joins)
    if(next()%3===0)s=pick(wrap)(s)
    const profile=next()%11===0?'gfmOff':next()%13===0?'toc':'product'
    add(s,'random',profile,next()%20===0)
  }
  for(const n of [128,512,1024,4096,8192]){
    add('a'.repeat(n),'longToken')
    add('普通😀'.repeat(Math.floor(n/4)),'longToken')
    add('a'.repeat(n)+' www.example.com/a(b)c) '+ 'b'.repeat(n),'longToken')
    add('a'.repeat(n)+' : middle www.example.org end', 'longToken')
  }
  const a='# Perf\n\nPERF_BEGIN cursor\n\n- TAB_PARENT\n- TAB_TARGET\n\n',b='\n\nPERF_END\n'
  const paragraph='Ordinary Markdown text with stable structure. '.repeat(11).trimEnd()+'\n\n'
  for(const kib of [128,1024]){
    const len=kib*1024-a.length-b.length
    add(a+paragraph.repeat(Math.floor(len/paragraph.length))+'w'.repeat(len%paragraph.length)+b,'longDocument','product')
  }
  assert.ok(cases.length>5000)
  const report={vendorSha:sha(raw),patchedSha:sha(patched),luteVersion:'1.7.6',vditorVersion:pkg.version,seed:'0x5e6c123b',requested:cases.length,projections,adjacent,passed:0,compared:0,groups:{},profiles:{},methodCounts:{},aggregateDigest:'',firstFailure:null}
  const aggregate=createHash('sha256')
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-lute-autolink-diff-'))
  const candidateFile=path.join(dir,'lute-patched.cjs')
  await fs.writeFile(candidateFile,patched,{flag:'wx'})
  let workers=[]
  function start(file){
    const w=new Worker(new URL(import.meta.url),{workerData:{file,emojis}})
    workers.push(w);return w
  }
  function ask(w,c){
    return new Promise((resolve,reject)=>{
      function cleanup(){w.off('message',receive);w.off('error',fail);w.off('exit',exit)}
      const receive=x=>{cleanup();if(x.id!==c.id)reject(Error('worker message identity'));else resolve(x)}
      const fail=e=>{cleanup();reject(e)}
      const exit=code=>{cleanup();reject(Error('worker exited '+code))}
      w.on('message',receive);w.on('error',fail);w.on('exit',exit)
      w.postMessage(c)
    })
  }
  async function save(){await fs.writeFile(out,JSON.stringify(report,null,2))}
  try{
    const old=start(vendor),candidate=start(candidateFile)
    // Verify actual GFM positive and disabled negative control, avoiding a
    // vacuous comparison caused by an accidentally disabled recognizer.
    const positive={id:-1,source:'prefix https://example.com tail www.example.org end',profile:'product'}
    const negative={...positive,id:-2,profile:'gfmOff'}
    const oldPositive=await ask(old,positive),newPositive=await ask(candidate,positive),off=await ask(old,negative)
    assert.ok(!oldPositive.error&&!newPositive.error&&!off.error)
    assert.ok(oldPositive.out.Md2HTML.includes('<a href="https://example.com">'))
    assert.ok(!off.out.Md2HTML.includes('<a href="https://example.com">'))
    assert.ok(exact(oldPositive.out.Md2HTML,newPositive.out.Md2HTML))
    report.positiveControl={old:oldPositive.out.Md2HTML,new:newPositive.out.Md2HTML,gfmOff:off.out.Md2HTML}
    for(const c of cases){
      const oldResult=await ask(old,c),newResult=await ask(candidate,c)
      const names=c.roundtrip?[...projections,...adjacent]:projections
      try{
        assert.ok(!oldResult.error&&!newResult.error,'engine error, not a valid equality case')
        assert.deepEqual(Object.keys(oldResult.out),names)
        assert.deepEqual(Object.keys(newResult.out),names)
        for(const m of names){
          if(!exact(oldResult.out[m],newResult.out[m]))throw Error('byte difference: '+m)
          aggregate.update(c.profile+'\0'+m+'\0'+sha(c.source)+'\0'+sha(oldResult.out[m])+'\n')
          report.compared++;report.methodCounts[m]=(report.methodCounts[m]??0)+1
        }
      }catch(e){
        report.firstFailure={id:c.id,group:c.group,profile:c.profile,sourceSha:sha(c.source),sourceLength:c.source.length,error:e.message,originalError:oldResult.error,candidateError:newResult.error}
        await fs.writeFile(out.replace(/\.json$/i,'-first-difference.json'),JSON.stringify({case:c,original:oldResult,candidate:newResult},null,2),{flag:'wx'})
        throw e
      }
      report.passed++;report.groups[c.group]=(report.groups[c.group]??0)+1;report.profiles[c.profile]=(report.profiles[c.profile]??0)+1
      if(report.passed%250===0){console.log('verified',report.passed,'/',cases.length,'outputs',report.compared);await save()}
    }
    report.aggregateDigest=aggregate.digest('hex')
    assert.equal(report.passed,report.requested)
    assert.equal(await fs.readFile(vendor,'utf8'),raw,'shared vendor untouched')
  }finally{
    for(const w of workers)await w.terminate()
    assert.equal(path.dirname(dir),os.tmpdir())
    assert.ok(path.basename(dir).startsWith('LocalMD-lute-autolink-diff-'))
    await fs.rm(dir,{recursive:true,force:true})
    report.cleanup=true;await save()
  }
  console.log(JSON.stringify({cases:report.passed,byteComparisons:report.compared,groups:report.groups,profiles:report.profiles,aggregateDigest:report.aggregateDigest}))
}
