import {expect,it} from 'vitest'
import {regexWorker,searchHit} from '../src/search'

it('returns a highlightable UTF-16 prefix within each cap, with no invented halves',()=>{
  const long='航'.repeat(99)+'🧩'
  const rows=['引🌋'+'甲'.repeat(37)+'标','标'+'甲'.repeat(98)+'🔬尾','前'+long+'末']
  for(const [i,text] of rows.entries()){
    const found=new RegExp(i===2?long:'标','u').exec(text)!
    const hit=searchHit('doc',i+1,text,found)
    const expected=['甲'.repeat(37)+'标','标'+'甲'.repeat(98),'前'+'航'.repeat(99)][i]
    expect(hit.excerpt).toBe(expected)
    expect(hit.match).toBe(i===2?'航'.repeat(99):'标')
    expect(hit.excerpt.includes(hit.match)).toBe(true)
    expect(text.slice(found.index,found.index+hit.match.length)).toBe(hit.match)
  }
})

it('does not repair authored characters or change regular expression flags',async()=>{
  const body='a\uFFFD🧩e\u0301z', lone='a\uD83Ez'
  for(const [s,p] of [[body,/\uFFFD🧩/u],[lone,/\uD83E/u],[body,/🧩/]] as const){
    const worker=regexWorker(p)
    try{
      const found=p.exec(s)!
      expect(await worker.scan('d',s)).toEqual([searchHit('d',1,s,found)])
      expect(searchHit('d',1,s,found)).toMatchObject({excerpt:s,match:found[0]})
    }finally{await worker.close()}
  }
})

it('the regex inspection bound neither invents a lone surrogate nor finds a scalar beyond the strict budget',async()=>{
  const text='甲'.repeat(2047)+'🧩末\n'+'乙'.repeat(2046)+'🧩末'
  for(const [pat,results] of [[/\uD83E$/u,[]],[/🧩/u,[[2,'🧩']]],[/.$/u,[[1,'甲'],[2,'🧩']]]] as const){
    const worker=regexWorker(pat)
    try{expect((await worker.scan('d',text)).map(v=>[v.line,v.match])).toEqual(results)}
    finally{await worker.close()}
  }
})

it('serves identical safe literal/regex result text from a BOM+CRLF document without rewriting it',async()=>{
  const {mkdtemp,mkdir,readFile,rm,stat,writeFile}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os'),path=await import('node:path')
  const {createServer}=await import('../src/server'),{parse}=await import('yaml')
  const tmp=await mkdtemp(path.join(tmpdir(),'localmd-search-unicode-'))
  let server:Awaited<ReturnType<typeof createServer>>|undefined
  try{
    const cfg=parse(await readFile('localmd.example.yaml','utf8')),root=path.join(tmp,'notes')
    cfg.roots=[{id:'notes',path:root,access:'edit'}];cfg.lan.sharesFile=path.join(tmp,'shares.yaml')
    Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
    await mkdir(root)
    const q='界'.repeat(99)+'🧩',file=path.join(root,'标本.md'),text='📙'+'甲'.repeat(37)+q
    const bytes=Buffer.from('\ufeff'+text+'\r\n');await writeFile(file,bytes)
    const before=(await stat(file,{bigint:true})).mtimeNs
    server=await createServer(cfg)
    const headers={host:new URL(server.origin).host,origin:server.origin}
    const login=await server.app.inject({url:'/api/session',method:'POST',headers,payload:{ticket:server.ticket().split('#')[1]}})
    expect(login.statusCode).toBe(200)
    const auth={...headers,cookie:String(login.headers['set-cookie']).split(';')[0],'x-csrf-token':login.json().csrf}
    for(const regex of [false,true]){
      const res=await server.app.inject({url:'/api/library/search',method:'POST',headers:auth,
        payload:{q,prefix:'notes',whole:false,caseSensitive:true,regex}})
      expect(res.statusCode).toBe(200)
      const result=res.json()
      expect(result.hits).toEqual([{docId:expect.any(String),line:1,excerpt:'甲'.repeat(37)+'界'.repeat(99),match:'界'.repeat(99),column:39,excerptOffset:37}])
      expect(result.skipped).toBe(0);expect(result.limited).toBe(false)
    }
    expect(await readFile(file)).toEqual(bytes);expect((await stat(file,{bigint:true})).mtimeNs).toBe(before)
  }finally{try{await server?.close()}finally{await rm(tmp,{recursive:true,force:true})}}
})

it('reports the exact later whole-word match and highlight offset',()=>{
  const line='wordlike word'
  const found=/(?<![\p{L}\p{N}_])word(?![\p{L}\p{N}_])/u.exec(line)!
  expect(searchHit('doc',4,line,found)).toEqual({docId:'doc',line:4,excerpt:line,match:'word',column:9,excerptOffset:9})
})
