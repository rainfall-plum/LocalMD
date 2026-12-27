import {expect,it,describe,vi,beforeAll} from 'vitest'
import {createRequire} from 'node:module'
import {AstViewCache,AST_VIEW_LIMITS,createCommandAstRenderer} from '../editor/ast-view'

const require=createRequire(import.meta.url)
let lute,render
beforeAll(()=>{
  require('../node_modules/vditor/dist/js/lute/lute.min.js')
  lute=globalThis.Lute.New()
  lute.SetHeadingID(true)
  render=s=>lute.RenderJSON(s)
})
const snap=(source='',meta={})=>({docId:'synthetic-fixture',sourceRevision:1,source,dialect:'vditor4.0.1/lute1.7.6/HeadingID=true',dirty:false,...meta})
const makeRenderer=raw=>vi.fn(()=>JSON.stringify(raw))
const fakeDoc={Type:'NodeDocument',Children:[{Type:'NodeParagraph',Children:[{Type:'NodeText',Data:'label'}]}]}
function nodes(view) {
  const out=[],work=[view.root]
  while(work.length){const n=work.pop();out.push(n);work.push(...n.children.slice().reverse())}
  return out
}
function deepFrozen(root){
  const work=[root]
  while(work.length){
    const v=work.pop()
    if(v!==null&&typeof v==='object'){
      expect(Object.isFrozen(v)).toBe(true)
      work.push(...Object.values(v))
    }
  }
}
const fixture=[
  '# Heading {custom}',
  '',
  '- First',
  '  - Child',
  '- Second',
  '',
  '1. Number one',
  '2. Number two',
  '',
  '- [x] Completed',
  '- [ ] Pending',
  '',
  '> Quoted **text**',
  '',
  '中文😀 and `inline code`',
  '',
  '```js',
  'const x = 1',
  '```',
  '',
  '| A | B |',
  '| :--- | ---: |',
  '| one | two |',
  '',
  '<!-- localmd:toc:start -->',
  ''].join('\n')

describe('S4-01 structural observation with the actual installed Lute',()=>{
  it('retains the exact original RenderJSON string, complete raw tree, node order, attributes and leaves',()=>{
    const s=snap(fixture),r=vi.fn(render),cache=new AstViewCache()
    const result=cache.resolve(s,r)
    expect(result.kind).toBe('ready')
    const view=result.view, expected=render(fixture)
    expect(view.renderedJson).toBe(expected)
    expect(view.root.raw).toEqual(JSON.parse(expected))
    const flat=nodes(view)
    expect(view.nodeCount).toBe(flat.length)
    expect(new Set(flat.map(n=>n.id)).size).toBe(flat.length)
    for(const n of flat){
      let raw=view.root.raw
      for(const i of n.path)raw=raw.Children[i]
      expect(n.raw).toBe(raw)
      expect(n.type).toBe(raw.Type)
      expect(n.children.map(child=>child.raw)).toEqual(raw.Children??[])
    }
    for(const type of ['NodeHeading','NodeList','NodeListItem','NodeTaskListItemMarker','NodeBlockquote','NodeCodeBlock','NodeTable','NodeText'])
      expect(flat.some(n=>n.type===type),type).toBe(true)
    expect(flat.find(n=>n.type==='NodeTaskListItemMarker'&&n.raw.TaskListItemChecked)?.raw.Data).toBe('[x]')
    expect(flat.find(n=>n.type==='NodeTable').raw.TableAligns).toBeDefined()
    expect(flat.find(n=>n.type==='NodeHeading').raw.HeadingLevel).toBe(1)
    expect(flat.some(n=>n.type==='NodeListItem'&&n.raw.ListData?.Marker)).toBe(true)
    deepFrozen(view)
    expect(cache.peek(s)).toBe(view)
    expect(cache.resolve(s,r)).toBe(result)
    expect(r).toHaveBeenCalledTimes(1)
  })
  it('the empty document is a real single NodeDocument, not an invented paragraph',()=>{
    const view=new AstViewCache().resolve(snap(''),render).view
    expect(view.root.raw).toEqual({Type:'NodeDocument'})
    expect(view.root.children).toEqual([])
    expect(view.nodeCount).toBe(1)
    expect(Object.hasOwn(view.root.raw,'Children')).toBe(false)
    expect(view.root.path).toEqual([])
  })
  it('distinct duplicate labels use revision-local paths; the AST does not prove exact source bytes',()=>{
    const source='same\n\nsame',cache=new AstViewCache(),s=snap(source)
    const a=cache.resolve(s,render).view, b=cache.resolve(snap(source+'\n',{sourceRevision:2}),render).view
    const duplicates=nodes(a).filter(n=>n.type==='NodeText'&&n.raw.Data==='same')
    expect(duplicates).toHaveLength(2)
    expect(duplicates[0].id).not.toBe(duplicates[1].id)
    expect(duplicates[0].path).not.toEqual(duplicates[1].path)
    expect(a.root.raw).toEqual(b.root.raw)
    expect(a.snapshot.source).not.toBe(b.snapshot.source)
    expect(a.root.id).not.toBe(b.root.id)
    expect(Object.hasOwn(a.root,'range')).toBe(false)
    expect(cache.peek(s)).toBeUndefined()
  })
  it('actual Lute at the initial source budget publishes one current view; no parse on ordinary peek or over-budget source',()=>{
    const para='Plain prose with safe text and new paragraphs. '.repeat(8).trimEnd()+'\n\n'
    const source=para.repeat(Math.floor(AST_VIEW_LIMITS.maxSourceLength/para.length))+
      'x'.repeat(AST_VIEW_LIMITS.maxSourceLength%para.length)
    expect(source.length).toBe(AST_VIEW_LIMITS.maxSourceLength)
    const c=new AstViewCache(),s=snap(source),r=vi.fn(render)
    const result=c.resolve(s,r)
    expect(result.kind).toBe('ready')
    expect(result.view.nodeCount).toBeGreaterThan(2)
    expect(result.view.renderedJson.length).toBeLessThanOrEqual(AST_VIEW_LIMITS.maxJsonLength)
    for(let i=0;i<20;i++){expect(c.peek(s)).toBe(result.view);expect(c.resolve(s,r)).toBe(result)}
    expect(c.resolve(snap(source+'x',{sourceRevision:2}),r)).toEqual({kind:'unavailable',reason:'sourceBudget'})
    expect(c.peek(s)).toBeUndefined()
    expect(r).toHaveBeenCalledTimes(1)
  })
  it('the same fixture/parser dialect produces deterministic JSON across separate Lute instances',()=>{
    const independent=globalThis.Lute.New();independent.SetHeadingID(true)
    expect(independent.RenderJSON(fixture)).toBe(render(fixture))
  })
})

describe('revision-scoped cache lifecycle',()=>{
  it('same key across request objects resolves once; a different doc or dialect always misses',()=>{
    const r=makeRenderer(fakeDoc),c=new AstViewCache(),s=snap('A')
    expect(c.peek(s)).toBeUndefined()
    const first=c.resolve(s,r)
    expect(c.resolve({...s},r)).toBe(first)
    const second=c.resolve({...s,docId:'another-document'},r)
    expect(second.kind).toBe('ready')
    expect(c.peek(s)).toBeUndefined()
    const third=c.resolve({...s,docId:'another-document',dialect:'different-options'},r)
    expect(third.kind).toBe('ready')
    expect(third.view).not.toBe(second.view)
    expect(r).toHaveBeenCalledTimes(3)
  })
  it('revision advances for undo A→B→A; stale old requests neither parse nor replace the current result',()=>{
    const r=makeRenderer(fakeDoc),c=new AstViewCache()
    const a=snap('A'),b=snap('B',{sourceRevision:2}),a2=snap('A',{sourceRevision:3})
    c.resolve(a,r);c.resolve(b,r)
    const last=c.resolve(a2,r)
    expect(c.resolve(a,r)).toEqual({kind:'unavailable',reason:'stale'})
    expect(c.resolve(b,r)).toEqual({kind:'unavailable',reason:'stale'})
    expect(c.peek(a)).toBeUndefined()
    expect(c.peek(a2)).toBe(last.view)
    expect(r).toHaveBeenCalledTimes(3)
  })
  it('same-revision source drift poisons the cache until a new revision or explicit reset',()=>{
    const r=makeRenderer(fakeDoc),c=new AstViewCache(),s=snap('A')
    c.resolve(s,r)
    const conflict=c.resolve({...s,source:'B'},r)
    expect(conflict).toEqual({kind:'unavailable',reason:'revisionConflict'})
    expect(c.peek(s)).toBeUndefined()
    expect(c.resolve(s,r)).toEqual(conflict)
    expect(c.resolve({...s,source:'B'},r)).toEqual(conflict)
    expect(r).toHaveBeenCalledTimes(1)
    expect(c.resolve({...s,source:'B',sourceRevision:2},r).kind).toBe('ready')
    expect(r).toHaveBeenCalledTimes(2)
    c.invalidate()
    expect(c.resolve(s,r).kind).toBe('ready')
  })
  it('a dialect change cannot hide same-revision source drift',()=>{
    const r=makeRenderer(fakeDoc),c=new AstViewCache(),s=snap('A')
    c.resolve(s,r)
    const result=c.resolve({...s,dialect:'new',source:'B'},r)
    expect(result).toEqual({kind:'unavailable',reason:'revisionConflict'})
    expect(c.peek(s)).toBeUndefined()
    expect(c.resolve({...s,dialect:'new'},r)).toEqual(result)
    expect(r).toHaveBeenCalledTimes(1)
    expect(c.resolve({...s,dialect:'new',source:'B',sourceRevision:2},r).kind).toBe('ready')
    expect(r).toHaveBeenCalledTimes(2)
  })
  it('dirty projection cannot use cached AST or request new parsing, and resolve invalidates previous view',()=>{
    const r=makeRenderer(fakeDoc),c=new AstViewCache(),s=snap('A')
    c.resolve(s,r)
    const dirty={...s,dirty:true}
    expect(c.peek(dirty)).toBeUndefined()
    expect(c.resolve(dirty,r)).toEqual({kind:'unavailable',reason:'dirty'})
    expect(c.peek(s)).toBeUndefined()
    expect(r).toHaveBeenCalledTimes(1)
    expect(c.resolve({...s,sourceRevision:2},r).kind).toBe('ready')
    expect(r).toHaveBeenCalledTimes(2)
  })
  it('ordinary peek misses/hits repeatedly without rendering even on new revisions; no timer/scheduling',()=>{
    const r=makeRenderer(fakeDoc),c=new AstViewCache(),s=snap('A')
    for(let i=0;i<10000;i++)expect(c.peek({...s,sourceRevision:i})).toBeUndefined()
    expect(r).not.toHaveBeenCalled()
    c.resolve(s,r)
    for(let i=0;i<10000;i++){expect(c.peek(s)).toBeDefined();expect(c.peek({...s,sourceRevision:i+2})).toBeUndefined()}
    expect(r).toHaveBeenCalledTimes(1)
    c.invalidate()
    expect(c.peek(s)).toBeUndefined()
  })
  it('a new parser error removes the previous view, caches exact failure, and permits explicit retry',()=>{
    const c=new AstViewCache(),r=makeRenderer(fakeDoc),a=snap('A'),b=snap('B',{sourceRevision:2})
    c.resolve(a,r)
    const broken=vi.fn(()=>{throw Error('synthetic parser failure')})
    expect(c.resolve(b,broken)).toEqual({kind:'unavailable',reason:'renderFailed'})
    expect(c.peek(a)).toBeUndefined()
    expect(c.peek(b)).toBeUndefined()
    expect(c.resolve(b,broken)).toEqual({kind:'unavailable',reason:'renderFailed'})
    expect(broken).toHaveBeenCalledTimes(1)
    c.invalidate()
    expect(c.resolve(b,r).kind).toBe('ready')
  })
  it('reentrant resolution cannot publish a stale result after invalidation or replacement',()=>{
    const c=new AstViewCache(),s=snap(),r=makeRenderer(fakeDoc)
    const outer=c.resolve(s,()=>{
      expect(c.resolve(s,r)).toEqual({kind:'unavailable',reason:'reentrant'})
      c.invalidate()
      return JSON.stringify(fakeDoc)
    })
    expect(outer).toEqual({kind:'unavailable',reason:'stale'})
    expect(c.peek(s)).toBeUndefined()
    const newer=snap('later',{sourceRevision:2})
    expect(c.resolve(s,()=>{c.resolve(newer,r);return JSON.stringify(fakeDoc)})).toEqual({kind:'unavailable',reason:'stale'})
    expect(c.peek(newer)).toBeDefined()
  })
  it.each([
    {docId:''},{dialect:''},{sourceRevision:-1},{sourceRevision:0.1},{sourceRevision:NaN},
    {sourceRevision:Infinity},{source:null},{dirty:undefined}
  ])('rejects invalid caller snapshot before parsing %o',meta=>{
    const c=new AstViewCache(),r=makeRenderer(fakeDoc)
    expect(c.resolve(snap('A',meta),r)).toEqual({kind:'unavailable',reason:'invalidSnapshot'})
    expect(r).not.toHaveBeenCalled()
  })
})

describe('strict observation budgets/schema; no guessed fields',()=>{
  it('preserves unknown node type/attributes, nested arrays, Data, Type, JSON escaping and omitted Children',()=>{
    const json=' {"Type":"NodeDocument","FutureData":{"foo":["\\u4e2d",1,true,null,{"new":5}]},"Children":[{"Type":"FutureNodeV99","Data":"x","Unknown":{"kind":"unseen","__proto__":{"key":1}}}]} '
    const result=new AstViewCache().resolve(snap('future'),()=>json)
    expect(result.kind).toBe('ready')
    expect(result.view.renderedJson).toBe(json)
    expect(result.view.root.raw).toEqual(JSON.parse(json))
    expect(result.view.root.children[0].type).toBe('FutureNodeV99')
    const child=result.view.root.children[0]
    expect(Object.hasOwn(child.raw,'Children')).toBe(false)
    expect(Object.hasOwn(child.raw.Unknown,'__proto__')).toBe(true)
    deepFrozen(result.view)
    expect(()=>{child.raw.Data='changed'}).toThrow()
    expect(()=>{child.path.push(99)}).toThrow()
  })
  it('source budget checks UTF-16 code units before invoking parser',()=>{
    const c=new AstViewCache({maxSourceLength:2}),r=makeRenderer(fakeDoc)
    expect(c.resolve(snap('😀'),r).kind).toBe('ready')
    expect(c.resolve(snap('😀x',{sourceRevision:2}),r)).toEqual({kind:'unavailable',reason:'sourceBudget'})
    expect(r).toHaveBeenCalledTimes(1)
    expect(c.peek(snap('😀'))).toBeUndefined()
  })
  it('JSON length budget is checked before JSON.parse or schema validation',()=>{
    const c=new AstViewCache({maxJsonLength:4}),r=vi.fn(()=>'{garbage far beyond the allowed budget}')
    expect(c.resolve(snap('x'),r)).toEqual({kind:'unavailable',reason:'jsonBudget'})
    expect(r).toHaveBeenCalledTimes(1)
  })
  it.each(['not json','{"Type":"NodeDocument","x":1e999}',''])('refuses invalid JSON or nonfinite values',json=>{
    expect(new AstViewCache().resolve(snap(),()=>json)).toEqual({kind:'unavailable',reason:'invalidJson'})
  })
  it.each([null,[],{}, {Type:9}, {Type:'NodeParagraph'}, {Type:'NodeDocument',Children:null},
    {Type:'NodeDocument',Children:[null]}, {Type:'NodeDocument',Children:[{Type:''}]}])('refuses malformed/unexpected AST schema %o',raw=>{
    expect(new AstViewCache().resolve(snap(),makeRenderer(raw))).toEqual({kind:'unavailable',reason:'invalidAst'})
  })
  it('limits AST node count and path depth independently of raw JSON attrs',()=>{
    expect(new AstViewCache({maxNodes:2}).resolve(snap(),makeRenderer(fakeDoc))).toEqual({kind:'unavailable',reason:'nodeBudget'})
    expect(new AstViewCache({maxDepth:1}).resolve(snap(),makeRenderer(fakeDoc))).toEqual({kind:'unavailable',reason:'depthBudget'})
  })
  it('deep or oversized unknown attributes obey depth/value budgets, not only Children',()=>{
    let deep=0
    for(let i=0;i<20;i++)deep={nest:deep}
    expect(new AstViewCache({maxJsonDepth:10}).resolve(snap(),makeRenderer({Type:'NodeDocument',Unknown:deep}))).toEqual({kind:'unavailable',reason:'depthBudget'})
    expect(new AstViewCache({maxJsonValues:12}).resolve(snap(),makeRenderer({Type:'NodeDocument',Unknown:Array(20).fill(1)}))).toEqual({kind:'unavailable',reason:'valueBudget'})
  })
  it('many deeply nested JSON/AST nodes yield a bound result, not recursive stack overflow',()=>{
    const json='{"Type":"NodeDocument","Children":['+'{"Type":"Child","Children":['.repeat(5000)+'{"Type":"Leaf"}'+']} '.repeat(5000)+']}'
    expect(new AstViewCache().resolve(snap(),()=>json)).toEqual({kind:'unavailable',reason:'depthBudget'})
  })
  it.each([0,-1,0.5,Infinity,NaN])('rejects invalid limit %s',limit=>{
    expect(()=>new AstViewCache({maxNodes:limit})).toThrow(RangeError)
    expect(Object.isFrozen(AST_VIEW_LIMITS)).toBe(true)
  })
})

describe('per-command explicit parser adapter',()=>{
  it('uses only exact canonical prior, including two separate commands on the same clean revision',()=>{
    const cache=new AstViewCache(),s=snap(fixture),r=vi.fn(render)
    const a=createCommandAstRenderer(cache,s,r),prior=a(s.source)
    expect(prior).toBe(render(fixture))
    expect(a(s.source)).toBe(prior)
    const independent=createCommandAstRenderer(cache,{...s},r)
    expect(independent(s.source)).toBe(prior)
    expect(r).toHaveBeenCalledTimes(1)
    const probe=s.source+'\n\nPROBE'
    const candidate=s.source.replace('First','First edited')
    const baseline='Earlier original'
    for(const text of [probe,candidate,baseline,probe,candidate,baseline])expect(a(text)).toBe(render(text))
    expect(r.mock.calls.slice(1).map(c=>c[0])).toEqual([probe,candidate,baseline,probe,candidate,baseline])
    expect(cache.peek(s).renderedJson).toBe(prior)
    expect(r).toHaveBeenCalledTimes(7)
  })
  it('new source revision, renderer dialect, and explicit invalidate require new prior observation',()=>{
    const cache=new AstViewCache(),r=vi.fn(render),s=snap('first')
    createCommandAstRenderer(cache,s,r)(s.source)
    const next=snap('second',{sourceRevision:2})
    createCommandAstRenderer(cache,next,r)(next.source)
    const mode={...next,dialect:'another-renderer-config'}
    createCommandAstRenderer(cache,mode,r)(mode.source)
    cache.invalidate()
    createCommandAstRenderer(cache,mode,r)(mode.source)
    expect(r.mock.calls.map(c=>c[0])).toEqual(['first','second','second','second'])
    expect(cache.peek(mode)).toBeDefined()
    expect(cache.peek(s)).toBeUndefined()
  })
  it('ordinary peek and unused adapter do no parsing; dirty adapter never reads or populates shared cache',()=>{
    const cache=new AstViewCache(),s=snap('ordinary'),r=vi.fn(render)
    createCommandAstRenderer(cache,s,r)
    for(let i=0;i<100;i++)expect(cache.peek({...s,sourceRevision:i})).toBeUndefined()
    expect(r).not.toHaveBeenCalled()
    const dirty={...s,dirty:true}
    const d=createCommandAstRenderer(cache,dirty,r)
    expect(d(dirty.source)).toBe(render(dirty.source))
    expect(cache.peek(s)).toBeUndefined()
    expect(cache.peek(dirty)).toBeUndefined()
    expect(r).toHaveBeenCalledTimes(1)
    createCommandAstRenderer(cache,s,r)(s.source)
    const dirtyAfter=createCommandAstRenderer(cache,dirty,r)
    expect(dirtyAfter(dirty.source)).toBe(render(dirty.source))
    // Dirty bypass is a renderer behavior, not authorization to edit.
    expect(r).toHaveBeenCalledTimes(3)
  })
  it('a source over the AST cache budget still uses the legacy explicit parser once per command',()=>{
    const paragraph='Ordinary prose with line boundaries. '.repeat(10).trimEnd()+'\n\n'
    const size=AST_VIEW_LIMITS.maxSourceLength+1
    const source=paragraph.repeat(Math.floor(size/paragraph.length))+'A'.repeat(size%paragraph.length),s=snap(source)
    expect(source.length).toBe(size)
    const c=new AstViewCache(),r=vi.fn(render),a=createCommandAstRenderer(c,s,r)
    const json=a(source)
    expect(JSON.parse(json).Type).toBe('NodeDocument')
    expect(a(source)).toBe(json)
    expect(c.peek(s)).toBeUndefined()
    expect(r).toHaveBeenCalledTimes(1)
    const b=createCommandAstRenderer(c,s,r)
    expect(b(source)).toBe(json)
    expect(b(source)).toBe(json)
    expect(r).toHaveBeenCalledTimes(2)
  })
  it.each([
    [{maxJsonLength:4},JSON.stringify(fakeDoc)],
    [{maxNodes:1},JSON.stringify(fakeDoc)],
    [{maxDepth:1},JSON.stringify(fakeDoc)],
    [{maxJsonValues:3},JSON.stringify(fakeDoc)],
    [{maxJsonDepth:1},JSON.stringify(fakeDoc)],
    [{},'not JSON'],
    [{},'{"Type":"NewDialectRoot"}']
  ])('preserves exact raw parser return without repeating render after cache declines %o',(limits,json)=>{
    const c=new AstViewCache(limits),s=snap('A'),r=vi.fn(()=>json),a=createCommandAstRenderer(c,s,r)
    expect(a(s.source)).toBe(json)
    expect(a(s.source)).toBe(json)
    expect(r).toHaveBeenCalledTimes(1)
    expect(c.peek(s)).toBeUndefined()
    // Negative cache from another explicit command must not invent a result:
    // this command is allowed one fallback invocation of its own parser.
    const b=createCommandAstRenderer(c,s,r)
    expect(b(s.source)).toBe(json)
    expect(b(s.source)).toBe(json)
    expect(r).toHaveBeenCalledTimes(2)
  })
  it('rethrows the exact parser exception, including non-Error throw, only calling it once',()=>{
    for(const error of [new Error('parser failed'),undefined,'failure']){
      const c=new AstViewCache(),s=snap('A'),r=vi.fn(()=>{throw error})
      for(let i=0;i<2;i++){
        const a=createCommandAstRenderer(c,s,r)
        for(let j=0;j<2;j++){
          let thrown=false
          try{a(s.source)}catch(e){thrown=true;expect(e).toBe(error)}
          expect(thrown).toBe(true)
        }
        expect(r).toHaveBeenCalledTimes(i+1)
      }
      expect(c.peek(s)).toBeUndefined()
    }
  })
  it('stale or conflicting source revision refuses cache use, without disguising it as parser fallback',()=>{
    const c=new AstViewCache(),r=vi.fn(render),s=snap('A',{sourceRevision:2})
    createCommandAstRenderer(c,s,r)(s.source)
    const stale=createCommandAstRenderer(c,snap('old',{sourceRevision:1}),r)
    expect(()=>stale('old')).toThrow('stale')
    expect(()=>stale('old')).toThrow('stale')
    const drift=createCommandAstRenderer(c,{...s,source:'drift'},r)
    expect(()=>drift('drift')).toThrow('revisionConflict')
    expect(()=>drift('drift')).toThrow('revisionConflict')
    expect(r).toHaveBeenCalledTimes(1)
  })
})
