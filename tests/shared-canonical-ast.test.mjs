import {describe,it,expect,beforeAll,vi} from 'vitest'
import {createRequire} from 'node:module'
import {AstViewCache,createCommandAstRenderer} from '../editor/ast-view'
import {buildBlockModel,buildCurrentBlockModel,blockWitnesses,BLOCK_LIMITS} from '../editor/block-model'
import {planBlockTransaction} from '../editor/block-transaction'
const require=createRequire(import.meta.url)
let render
beforeAll(()=>{
  require('../node_modules/vditor/dist/js/lute/lute.min.js')
  const lute=globalThis.Lute.New();lute.SetHeadingID(true)
  render=s=>lute.RenderJSON(s)
})
const snap=(source,extra={})=>({source,sourceRevision:1,docId:'doc',dialect:'pinned-epoch-1',dirty:false,...extra})
describe('current canonical observation shared only for the settled source',()=>{
  it.each([
    'alpha\n\nbeta\n\ngamma',
    '## Head\n\nAlpha\n\n- Parent\n  - Child\n- End\n\nBravo',
    'A\r\n\r\n~~~txt\r\nx\r\n~~~\r\n\r\nB',
    '| H | J |\n| --- | --- |\n| a | b |\n\nTail',
    'x\n\n- `lmd:toggle` fold\n  - child\n\ny',
    '---\nx: 1\n---\n\nA\n\nB',
    '[a][id]\n\n[id]: /path\n\nZ',
    '- [x] done\n- [ ] next\n\nZ',
    'same\n\nsame',
    'x\rbroken'
  ])('matches legacy independent proof for strict and fast policies: %s',source=>{
    const cache=new AstViewCache(),f=vi.fn(render),s=snap(source)
    for(const policy of [false,true,false]){
      const baseline=buildBlockModel(source,1,render,policy)
      const result=buildCurrentBlockModel(s,cache,f,policy)
      expect(result).toEqual(baseline)
      if(result.ok)expect(blockWitnesses(result.model)).toEqual(blockWitnesses(baseline.model))
    }
    if(cache.peek(s))expect(f.mock.calls.filter(([str])=>str===source)).toHaveLength(1)
  })
  it('does not skip independently proved boundaries or candidate parsing',()=>{
    const source='## Head\n\nAlpha\n\n- Parent\n  - Child\n- End\n\nBravo',cache=new AstViewCache(),f=vi.fn(render),s=snap(source)
    const a=buildCurrentBlockModel(s,cache,f,false),b=buildCurrentBlockModel(s,cache,f,true)
    expect(a.ok).toBe(true);expect(b.ok).toBe(true)
    expect(f.mock.calls.filter(([str])=>str===source)).toHaveLength(1)
    expect(f.mock.calls.filter(([str])=>str.includes('LOCALMDBLOCKBOUNDARY'))).toHaveLength(2)
    expect(blockWitnesses(a.model)[0]).toBe(blockWitnesses(b.model)[0])
    const before=f.mock.calls.length
    const p=planBlockTransaction(a.model,{first:1,last:1},{type:'move',before:4},f)
    expect(p.ok).toBe(true);expect(f.mock.calls.length).toBeGreaterThan(before)
    expect(f.mock.calls.slice(before).some(([str])=>str===p.expectedText)).toBe(true)
  })
  it('reuses heading renderer and rejects dirty/stale/conflicting snapshots',()=>{
    const s=snap('A\n\nB'),c=new AstViewCache(),f=vi.fn(render)
    const heading=createCommandAstRenderer(c,s,f)
    expect(heading(s.source)).toBe(render(s.source))
    expect(buildCurrentBlockModel(s,c,f,true).ok).toBe(true);expect(f).toHaveBeenCalledTimes(1)
    expect(buildCurrentBlockModel({...s,dirty:true},c,f,true).ok).toBe(false)
    expect(c.peek(s)).toBeUndefined()
    const newer={...s,sourceRevision:2,source:'X\n\nY'}
    expect(buildCurrentBlockModel(newer,c,f,true).ok).toBe(true)
    expect(buildCurrentBlockModel(s,c,f,true).ok).toBe(false)
    expect(buildCurrentBlockModel({...newer,source:s.source},c,f,true).ok).toBe(false)
    expect(buildCurrentBlockModel(newer,c,f,true).ok).toBe(false)
    c.invalidate()
    expect(buildCurrentBlockModel(newer,c,f,true).ok).toBe(true)
  })
  it('retries a prior parser failure, preserves budgets and never aliases a variant',()=>{
    const s=snap('A\n\nB'),c=new AstViewCache(),f=vi.fn(render)
    expect(buildCurrentBlockModel(s,c,()=>'{bad',true).ok).toBe(false)
    expect(buildCurrentBlockModel(s,c,f,true).ok).toBe(true)
    expect(f).toHaveBeenCalledTimes(1)
    expect(buildCurrentBlockModel({...s,source:'X'.repeat(BLOCK_LIMITS.line+1),sourceRevision:2},c,f,true)).toEqual({ok:false,reason:'lineBudget'})
    const other={...s,docId:'other'}
    expect(buildCurrentBlockModel(other,c,f,true).ok).toBe(true)
    expect(f).toHaveBeenCalledTimes(2)
    expect(buildCurrentBlockModel({...other,dialect:'another-epoch'},c,f,true).ok).toBe(true)
    expect(f).toHaveBeenCalledTimes(3)
  })
})
