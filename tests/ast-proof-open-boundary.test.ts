import {createRequire} from 'node:module'
import {beforeAll,describe,expect,it} from 'vitest'
import {BLOCK_LIMITS,buildBlockModel,isManagedBlock,type BlockModel} from '../editor/block-model'
import type {RenderAstJson} from '../editor/ast-view'

const require=createRequire(import.meta.url)
const legacy='LOCALMDBLOCKBOUNDARY',exhausted=legacy+'X'.repeat(12)
let render:RenderAstJson
beforeAll(()=>{
  require('../node_modules/vditor/dist/js/lute/lute.min.js')
  const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string;SetHeadingID:(v:boolean)=>void}}}).Lute.New()
  lute.SetHeadingID(true);render=s=>lute.RenderJSON(s)
})
function observe(source:string,exactParagraphs=false,parser:RenderAstJson=render){
  const calls:string[]=[]
  const result=buildBlockModel(source,7,s=>{calls.push(s);return parser(s)},exactParagraphs)
  return {result,calls}
}
const rawBlocks=(model:BlockModel)=>model.blocks.map(b=>model.source.slice(b.start,b.end))
function modelOf(result:ReturnType<typeof buildBlockModel>){
  if(!result.ok)throw new Error(result.reason)
  return result.model
}
const paragraphs=(count:number,width:number)=>Array.from({length:count},()=> 'A'.repeat(width))

describe('bounded alternate root boundary marker (actual pinned Lute)',()=>{
  it('keeps the legacy marker and parser call count, including the literal fast path',()=>{
    const source='Alpha\n\nBeta'
    const strict=observe(source)
    expect(rawBlocks(modelOf(strict.result))).toEqual(['Alpha','Beta'])
    expect(strict.calls).toEqual([source,'Alpha\n\n'+legacy+'\n\nBeta'])
    const fast=observe(source,true)
    expect(rawBlocks(modelOf(fast.result))).toEqual(['Alpha','Beta'])
    expect(fast.calls).toEqual([source])
    const collision=legacy+'\n\nBeta'
    expect(observe(collision).calls).toEqual([collision,legacy+'\n\n'+legacy+'X\n\nBeta'])
  })
  it('allocates a deterministic absent token after the full old suffix is exhausted',()=>{
    const first=exhausted+' LMDQ0000 LMDQ0001',last='Other **strong** text'
    const source=first+'\n\n'+last
    for(const exact of [false,true]){
      const {result,calls}=observe(source,exact)
      const model=modelOf(result)
      expect(model.source).toBe(source)
      expect(model.revision).toBe(7)
      expect(rawBlocks(model)).toEqual([first,last])
      expect(model.blocks.map(b=>[b.start,b.end])).toEqual([[0,first.length],[first.length+2,source.length]])
      expect(source).not.toContain('LMDQ0002')
      expect(calls).toEqual([source,first+'\n\nLMDQ0002\n\n'+last])
    }
  })
  const nearBudgetCases:[number,number,number,string][]=[
    [238,119998,130976,legacy],
    [239,120498,125488,'LMDQ0000']
  ]
  it.each(nearBudgetCases)('admits %i-unit paragraphs when the selected probe alone fits the unchanged limits',(width,originalLength,probeLength,marker)=>{
    const lines=paragraphs(500,width),source=lines.join('\n\n')
    expect(source.length).toBe(originalLength)
    if(width===239)expect(lines.join('\n\n'+legacy+'\n\n').length).toBe(131476)
    const {result,calls}=observe(source)
    const model=modelOf(result)
    expect(rawBlocks(model)).toEqual(lines)
    expect(model.source).toBe(source)
    expect(calls).toHaveLength(2)
    expect(calls[1]).toBe(lines.join('\n\n'+marker+'\n\n'))
    expect(calls[1].length).toBe(probeLength)
    expect(calls[1].length).toBeLessThanOrEqual(BLOCK_LIMITS.source)
  },30_000)
  it('does not raise the source budget when even the compact probe is too long',()=>{
    // 512 * 254^2 stays inside lineWork; the real source is within 128 Ki units.
    const source=paragraphs(512,254).join('\n\n')
    expect(source.length).toBe(131070)
    const {result,calls}=observe(source)
    expect(result).toEqual({ok:false,reason:'probeSourceBudget'})
    expect(calls).toEqual([source])
  },30_000)
  it('does not raise the line count budget when shortening the token cannot help',()=>{
    const paragraph=Array.from({length:7},()=> 'A').join('\n')
    const source=Array.from({length:512},()=>paragraph).join('\n\n')
    expect(source.split('\n')).toHaveLength(4095)
    const {result,calls}=observe(source)
    expect(result).toEqual({ok:false,reason:'probeLineBudget'})
    expect(calls).toEqual([source])
  },30_000)
  it('still refuses original source and line budget overflow before any parse',()=>{
    for(const source of ['A'.repeat(BLOCK_LIMITS.source+1),'A'.repeat(BLOCK_LIMITS.line+1)]){
      const {result,calls}=observe(source)
      expect(result.ok).toBe(false)
      expect(calls).toHaveLength(0)
    }
  })
  it.each([false,true])('does not retry the parser when a root or sentinel is unproved (compact=%s)',compact=>{
    const first=compact?exhausted:'Alpha',source=first+'\n\nBeta'
    for(const changedRoot of [0,1]){
      const {result,calls}=observe(source,false,marked=>{
        const json=render(marked)
        if(marked===source)return json
        const ast=JSON.parse(json)
        ast.Children[changedRoot].Children[0].Data='Wrong witness'
        return JSON.stringify(ast)
      })
      expect(result).toEqual({ok:false,reason:'unprovenBoundaries'})
      expect(calls).toEqual([source,first+'\n\n'+(compact?'LMDQ0000':legacy)+'\n\nBeta'])
    }
  })
  it('does not retry a malformed parser result as if it were an input budget miss',()=>{
    const source='Alpha\n\nBeta'
    const {result,calls}=observe(source,false,s=>s===source?render(s):'{invalid')
    expect(result).toEqual({ok:false,reason:'unprovenBoundaries'})
    expect(calls).toEqual([source,'Alpha\n\n'+legacy+'\n\nBeta'])
  })
  it('does not turn a managed or unclosed source into an editable model',()=>{
    for(const source of [exhausted+'\n\n<!-- localmd:toc:start -->\n\nManaged',exhausted+'\n\n~~~txt\nUnclosed']){
      expect(observe(source).result.ok).toBe(false)
    }
  })
})

it('distinguishes genuine managed scopes from structural protection for source-native words',()=>{
 const source='<!-- localmd:toc:start -->\n\nAlpha\n\n<!-- localmd:toc:end -->\n\nAlpha `lmd:toggle` Bravo'
 const model=modelOf(observe(source).result)
 const real=model.blocks.find(b=>model.source.slice(b.start,b.end)==='Alpha')!
 const literal=model.blocks.at(-1)!
 expect(real.protected).toBe(true);expect(isManagedBlock(model,real.index)).toBe(true)
 expect(literal.protected).toBe(true);expect(isManagedBlock(model,literal.index)).toBe(false)
 const directory=modelOf(observe('<!-- localmd:directory-index-v1 -->\n\nIndex').result)
 expect(directory.blocks.every(b=>isManagedBlock(directory,b.index))).toBe(true)
})