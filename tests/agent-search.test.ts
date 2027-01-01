import {expect,it,vi} from 'vitest'
import {Worker} from 'node:worker_threads'
import {readFile,mkdtemp,mkdir,writeFile,stat,rm} from 'node:fs/promises'
import {once} from 'node:events'
import {createServer as listen} from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {parse} from 'yaml'
import {agentSearchGrants,agentSearchRoute} from '../src/agent-search'
import {scanAgentText} from '../src/agent-search-scan'
import {searchMatcher} from '../src/search-matcher'
import {createServer} from '../src/server'
import {AGENT_DEFAULT_CHARS,AGENT_MIN_CHARS,AGENT_MAX_CHARS} from '../src/agent-search-limits'
import {requestAgentSearch} from '../src/agent-search-client'

it('scopes grants by enabled instance, one use and expiry; allocation is bounded',()=>{
  let t=100
  const off=agentSearchGrants(false),a=agentSearchGrants(true,()=>t),b=agentSearchGrants(true)
  expect(off.issue()).toBeUndefined()
  expect(()=>off.consume(undefined)).toThrow()
  const token=a.issue()!
  expect(()=>b.consume('Bearer '+token)).toThrow()
  a.consume('Bearer '+token);expect(()=>a.consume('Bearer '+token)).toThrow()
  const later=a.issue()!;t+=30000;expect(()=>a.consume('Bearer '+later)).toThrow()
  for(let i=0;i<64;i++)expect(a.issue()).toBeTruthy()
  expect(a.issue()).toBeUndefined();t+=30001;expect(a.issue()).toBeTruthy()
})
it('classifies source, bounds context/matches, ignores zero-width matches and preserves Unicode',()=>{
  const src='# alpha\n😀foobar foo foo\n~~~txt\n# NOT HEADING\nFoO\n~~~\n## beta\n'+'x'.repeat(100)+'\n'
  const scan=(m:RegExp,section:'any'|'code'='any',ctx=0)=>scanAgentText(src,m,{limit:10,offset:0,section,context:ctx}).rows.map(v=>v.hit)
  expect(scan(searchMatcher('foo',false,false,true)).map(h=>[h.line,h.column,h.heading,h.section])).toEqual([[2,10,'alpha','body'],[2,14,'alpha','body'],[5,1,'alpha','code']])
  expect(scan(searchMatcher('foo',false,true,true))).toHaveLength(2)
  expect(scan(searchMatcher('fo+',true,false,true),'code',3)).toEqual([{line:5,column:1,length:3,match:'FoO',before:'',after:'',section:'code',heading:'alpha'}])
  expect(scan(/x{100}/u)[0]).toMatchObject({match:'x'.repeat(96),length:100,matchTruncated:true})
  expect(scan(/(?=.)/u)).toEqual([])
  expect(scan(/foobar/u,'any',1)[0].before).toBe('')
  expect(scanAgentText('a'.repeat(16385)+'\nshort',/short/u,{limit:10,offset:0,section:'any',context:0}).longLines).toBe(1)
})
const markerSource=[
  '# Key','a key keyhole _key key2 KEY','~~~ts','Key key','~~~','# End','𠮷key',
  'key', 'L'.repeat(16385), 'key 𠮷 KEY', ''
].join('\r\n')
it.each([
  {q:'key',whole:true,section:'heading',rows:[[1,3]]},
  {q:'key',whole:true,section:'code',rows:[[4,1],[4,5]]},
  {q:'key',whole:true,section:'body',rows:[[2,3],[2,25],[8,1],[10,1],[10,8]]},
  {q:'KEY',whole:true,exact:true,section:'any',rows:[[2,25],[10,8]]},
  {q:'key',whole:true,exact:true,section:'code',rows:[[4,5]]},
  {q:'key',whole:false,section:'body',rows:[[2,3],[2,7],[2,16],[2,20],[2,25],[7,3],[8,1],[10,1],[10,8]]},
  {q:'𠮷',whole:false,section:'body',rows:[[7,1],[10,5]]},
  {q:'[Kk]ey',regex:true,exact:true,whole:true,section:'code',rows:[[4,1],[4,5]]},
  {q:'not present',whole:false,section:'any',rows:[]},
  {q:'(?=.)',regex:true,whole:false,section:'any',rows:[]}
] as const)('keeps UTF-16 source coordinates and section across resumed $q/$section scans',row=>{
  const matcher=searchMatcher(row.q,row.regex===true,row.exact===true,row.whole)
  const options={limit:128,offset:0,context:5,section:row.section}
  const all=scanAgentText(markerSource,matcher,options)
  expect(all.rows.map(({hit})=>[hit.line,hit.column])).toEqual(row.rows)
  // Every match is a valid resume anchor, including those in an open fence.
  all.rows.forEach(({offset,hit},i)=>{
    const remaining=scanAgentText(markerSource,matcher,{...options,offset}).rows
    expect(remaining.map(v=>v.hit)).toEqual(all.rows.slice(i).map(v=>v.hit))
    expect(markerSource.slice(offset,offset+hit.length)).toBe(hit.match)
  })
})
it('accepts only canonical scope and bounded matching options over an authenticated real loopback request',async()=>{
  const r=await mkdtemp(path.join(tmpdir(),'localmd-agent-search-')),docs=path.join(r,'notes')
  const free=listen().listen(0,'127.0.0.1');await once(free,'listening');const port=(free.address() as {port:number}).port;await new Promise<void>(resolve=>free.close(()=>resolve()))
  const cfg=parse(await readFile('localmd.example.yaml','utf8'));cfg.server.port=port;cfg.agentSearch={enabled:true}
  cfg.roots=[{id:'notes',access:'edit',path:docs}];cfg.storage.stateDir=path.join(r,'state');cfg.storage.imageDir=path.join(r,'images');cfg.lan.sharesFile=path.join(r,'shares.yaml')
  cfg.scan.excludeFiles=['excluded.md']
  const file=path.join(docs,'Bash','text.md')
  const body='# Bash\n'+('x '.repeat(12))+'Needle Needle\n~~~bash\nneedle\n~~~\n'
  let svr:Awaited<ReturnType<typeof createServer>>|undefined
  try{
    await mkdir(path.dirname(file),{recursive:true});await writeFile(file,body)
    await writeFile(path.join(docs,'excluded.md'),'Needle EXCLUDED')
    await writeFile(path.join(docs,'elsewhere.md'),'Needle other '+('big '.repeat(500)))
    const cacheDir=path.join(docs,'LongLineCache');await mkdir(cacheDir)
    // The same no-hit Han query must report omission identically before and
    // after the cache has a negative trigram witness for this document.
    await writeFile(path.join(cacheDir,'long.md'),'# head\r\n'+'a'.repeat(16385)+'\r\n~~~txt\r\n'+'b'.repeat(16385)+'\r\n~~~\r\n'+'c'.repeat(16384)+'\r\n')
    const budgets=path.join(docs,'Budget');await mkdir(budgets)
    await writeFile(path.join(budgets,'多命中.md'),('# 标题\n'+('上'.repeat(64)+'文'.repeat(120)+'下'.repeat(64)+'\n').repeat(50))+'末'.repeat(16385))
    await writeFile(path.join(budgets,'过大.md'),'z'.repeat(2*1024*1024+1))
    const many=path.join(docs,'Many');await mkdir(many)
    await writeFile(path.join(many,'one.md'),('hit hit hit hit hit\n').repeat(30))
    await writeFile(path.join(many,'two.md'),('hit hit hit hit hit\n').repeat(30))
    const compact=path.join(docs,'Compact','long-folder-'.repeat(5));await mkdir(compact,{recursive:true})
    await writeFile(path.join(compact,'长'.repeat(72)+'.md'),'# '+'标题'.repeat(32)+'\n'+('🐶'.repeat(60)+'"'.repeat(40)+'\\'.repeat(20)+'\n').repeat(3))
    const denseDir=path.join(docs,'Dense');await mkdir(denseDir)
    // Many short hits followed by a long line: worker lookahead may see that
    // line early, but omission accounting must belong to its actual page.
    const denseHits='query '.repeat(650)+'\n'+'L'.repeat(16385)+'\nquery\n'
    await writeFile(path.join(denseDir,'dense.md'),denseHits)
    const before=await stat(file,{bigint:true})
    svr=await createServer(cfg);await svr.app.listen({port,host:'127.0.0.1'})
    const server=svr,url=server.origin+agentSearchRoute
    const post=(payload:object,token:string|undefined=server.issueSearchGrant(),extra:Record<string,string>={})=>
      fetch(url,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...extra},body:JSON.stringify(payload)})
    const cacheReq={q:'\u4e0d\u5b58\u5728',rootId:'notes',directory:'LongLineCache',maxChars:512}
    for(const [section,longLines] of [['any',2],['body',1],['code',1],['heading',0]] as const){
      for(let attempt=0;attempt<2;attempt++){
        const raw=await (await post({...cacheReq,section})).text()
        expect.soft(raw.length).toBeLessThanOrEqual(cacheReq.maxChars)
        expect.soft(JSON.parse(raw)).toMatchObject({returned:0,scanned:1,skipped:0,longLines,partial:!!longLines,nextCursor:null})
      }
    }
    expect((await post({q:'Needle'},'')).status).toBe(401)
    const token=server.issueSearchGrant()!
    expect((await post({q:'Needle'},token,{origin:server.origin})).status).toBe(403)
    expect((await fetch(server.origin+'/api/catalog',{headers:{authorization:'Bearer '+token}})).status).toBe(401)
    expect((await post({q:'Needle'},token)).status).toBe(200)
    expect((await post({q:'Needle'},token)).status).toBe(401)
    expect((await post({q:'Needle',directory:'../'})).status).toBe(400)
    expect((await post({q:'Needle',limit:51})).status).toBe(400)
    for(const invalid of [AGENT_MIN_CHARS-1,AGENT_MAX_CHARS+1,512.5,'1024',null]){
      expect((await post({q:'Needle',maxChars:invalid})).status).toBe(400)
    }
    async function page(payload:Record<string,unknown>){
      const r=await post(payload),raw=await r.text()
      expect(r.status,raw).toBe(200);expect(raw.length).toBeLessThanOrEqual(Number(payload.maxChars??AGENT_DEFAULT_CHARS))
      return JSON.parse(raw) as any
    }
    expect((await post({q:'(',regex:true})).status).toBe(400)
    expect((await post({q:'(a+)+',regex:true})).status).toBe(400)
    expect((await post({q:'Needle',unknown:'flag'})).status).toBe(400)
    expect((await post({q:'Needle',directory:'Bash'})).status).toBe(400)
    const req={q:'needle',whole:true,rootId:'notes',directory:'Bash',maxChars:512}
    const first=await page(req)
    expect(first).toMatchObject({version:1,returned:2,partial:true,reason:'responseBudget',skipped:0})
    const note=first.documents[0];expect(note).toMatchObject({rootId:'notes',path:'Bash/text.md'});expect(note.hits[0]).toMatchObject({line:2,column:25,length:6,match:'Needle',heading:'Bash',section:'body'})
    expect(note.hits[0]).not.toHaveProperty('before');expect(JSON.stringify(first)).not.toContain('x x x')
    const remaining=await page({...req,maxChars:4096,cursor:first.nextCursor})
    expect(remaining.returned).toBe(1);expect(remaining.nextCursor).toBeNull()
    expect(remaining.documents[0].hits.map((h:any)=>[h.line,h.column])).toEqual([[4,1]])
    expect((await post({...req,q:'different',cursor:first.nextCursor})).status).toBe(400)
    const exact=await (await post({q:'Needle',docId:note.docId,caseSensitive:true,context:3})).json() as any
    expect(exact.returned).toBe(2);expect(exact.documents[0].hits[0]).toMatchObject({before:' x ',after:' Ne'})
    const code=await (await post({q:'N[e]{2}dle',regex:true,section:'code'})).json() as any
    expect(code.returned).toBe(1);expect(code.documents[0].hits[0].line).toBe(4)
    expect((await(await post({q:'EXCLUDED'})).json() as any).returned).toBe(0)
    expect((await(await post({...req,q:'missing'})).json() as any).partial).toBe(false)
    const denseReq={q:'query',rootId:'notes',directory:'Dense',maxChars:512}
    const sent=vi.spyOn(Worker.prototype,'postMessage')
    let firstLimit:number
    try{
      const small=await page(denseReq)
      expect(small.nextCursor).toBeTruthy();expect(small.returned).toBeGreaterThan(0)
      const scans=sent.mock.calls.map(c=>c[0]).filter(v=>v?.text===denseHits&&v?.options)
      expect(scans).toHaveLength(1);firstLimit=scans[0].options.limit
    }finally{sent.mockRestore()}
    let denseCursor:string|undefined,omittedLines=0
    const denseLocs:string[]=[]
    do{
      // Vary budgets using the same cursor, including a very short page
      // followed by one large enough to cross the omitted source line.
      const r=await page({...denseReq,maxChars:!denseCursor?512:denseLocs.length<450?12000:32768,cursor:denseCursor})
      omittedLines+=r.longLines
      denseLocs.push(...r.documents.flatMap((g:any)=>g.hits.map((h:any)=>h.line+':'+h.column)))
      denseCursor=r.nextCursor??undefined;expect(denseLocs.length).toBeLessThanOrEqual(651)
    }while(denseCursor)
    expect(denseLocs).toEqual([...Array.from({length:650},(_,i)=>'1:'+(i*6+1)),'3:1'])
    expect.soft(omittedLines).toBe(1)
    expect(firstLimit).toBeLessThanOrEqual(12)
    const budget={q:'文+',regex:true,rootId:'notes',directory:'Budget',context:64,maxChars:4096}
    const big=await page(budget)
    expect(big.returned).toBeGreaterThan(0);expect(big.returned).toBeLessThan(50)
    expect(big.reason).toBe('responseBudget');expect(big.nextCursor).toBeTruthy()
    expect(JSON.stringify(big).length).toBeLessThanOrEqual(4096)
    expect(big.documents[0].hits[0]).toMatchObject({length:120,matchTruncated:true})
    const omitted=await(await post({...budget,q:'missing'})).json() as any
    expect(omitted).toMatchObject({partial:true,skipped:1,longLines:1,nextCursor:null,returned:0})
    // Real raw serialized body, not just the length of concatenated snippets.
    const full=await page({q:'hit',directory:'Many',rootId:'notes',maxChars:AGENT_MAX_CHARS})
    expect(full.returned).toBe(300);expect(full.nextCursor).toBeNull()
    expect((await page({q:'hit',directory:'Many',rootId:'notes'})).returned).toBeGreaterThan(50)
    const locations=(payload:any)=>payload.documents.flatMap((g:any)=>g.hits.map((h:any)=>[g.docId,h.line,h.column,h.length]))
    let cursor:string|undefined,all:unknown[]=[],p=0
    const cursors=new Set<string>()
    do{
      const result=await page({q:'hit',directory:'Many',rootId:'notes',maxChars:p%2?2300:1200,cursor})
      expect(result.returned).toBeGreaterThan(0)
      all.push(...locations(result));cursor=result.nextCursor??undefined;p++
      if(cursor){expect(cursors.has(cursor)).toBe(false);cursors.add(cursor)}
      expect(p).toBeLessThan(50)
    }while(cursor)
    expect(all).toEqual(locations(full))
    // A small cap must still advance a large/escaped match, even with a long
    // path and requested context. The second page can raise the same budget.
    const dense={q:'🐶+',regex:true,directory:'Compact',rootId:'notes',context:64,maxChars:512}
    const tiny=await page(dense)
    expect(tiny.returned).toBe(1);expect(tiny.nextCursor).toBeTruthy()
    const compactHit=tiny.documents[0].hits[0]
    expect(compactHit).toMatchObject({line:2,column:1,length:120,matchTruncated:true,detailTruncated:true})
    expect(compactHit.match).toMatch(/^(?:🐶)+$/u)
    expect(tiny.documents[0].pathTruncated).toBe(true)
    expect(locations(await page({...dense,maxChars:8192,cursor:tiny.nextCursor})).map((v:any)=>v[1])).toEqual([3,4])
    const none=await page({q:'absent',directory:'Many',rootId:'notes',maxChars:512})
    expect(none).toMatchObject({partial:false,returned:0,nextCursor:null})
    // Exercise the exact HTTP transport used by the native CLI. A compact
    // Unicode result may legally exceed the former fixed 32 KiB byte cap.
    const bridge=await requestAgentSearch({port,bearer:server.issueSearchGrant()!},JSON.stringify({...budget,maxChars:AGENT_MAX_CHARS}))
    expect(bridge.ok).toBe(true)
    expect(Buffer.byteLength(bridge.text)).toBeGreaterThan(32768);expect(bridge.text.length).toBeLessThanOrEqual(AGENT_MAX_CHARS)
    expect(JSON.parse(bridge.text).returned).toBe(50)
    expect(await readFile(file,'utf8')).toBe(body);expect((await stat(file,{bigint:true})).mtimeNs).toBe(before.mtimeNs)
    await writeFile(file,'# changed\nNeedle\n')
    expect((await post({...req,cursor:first.nextCursor})).status).toBe(409)
  }finally{try{await svr?.close()}finally{await rm(r,{recursive:true,force:true})}}
},60000)
