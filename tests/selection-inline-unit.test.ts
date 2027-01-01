import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {sourceInlineUnitAllowed} from '../editor/selection-inline-unit'
const req=createRequire(import.meta.url);req('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const cases=[
 {source:'| First | Last |\n| --- | --- |\n| Alpha | Bravo |',sel:'Alpha | Bravo',ok:false},
 {source:'| First | Last |\n| --- | --- |\n| Alpha | Bravo |',sel:'Alpha',ok:true},
 {source:'| First | Last |\n| --- | --- |\n| Alpha | Bravo |',sel:'| Alpha',ok:false},
 {source:'| First | Last |\n| --- | --- |\n| Alpha | Bravo |',sel:'---',ok:false},
 {source:'# Alpha\n\nBravo',sel:'Alpha\n\nBravo',ok:false},
 {source:'# Alpha\n\nBravo',sel:'Alpha',ok:true},
 {source:'- Alpha\n- Bravo',sel:'Alpha\n- Bravo',ok:false},
 {source:'- Alpha\n- Bravo',sel:'Bravo',ok:true},
 {source:'- [ ] Alpha',sel:'Alpha',ok:true},
 {source:'Before **Alpha** Bravo',sel:'Bravo',ok:true},
 {source:'Before **Alpha** Bravo',sel:'Alpha',ok:true},
 {source:'Before **Alpha** Bravo',sel:'Alpha** Bravo',ok:false},
 {source:'Before [Alpha](https://example.com) Bravo',sel:'Alpha',ok:false},
 {source:'Before `Alpha` Bravo',sel:'Alpha',ok:false},
 {source:'```txt\nAlpha Bravo\n```',sel:'Alpha',ok:false},
 {source:'Alpha | Bravo',sel:'Alpha | Bravo',ok:true},
]
describe('source inline insertion owns one AST leaf',()=>{
 for(const name of ['link','inline-code'] as const)it.each(cases)(name+' $sel → $ok',({source,sel,ok})=>{
  const m=buildBlockModel(source,1,md=>lute.RenderJSON(md))
  expect(m.ok).toBe(true)
  if(!m.ok)return
  const start=source.indexOf(sel);expect(start).toBeGreaterThanOrEqual(0)
  expect(sourceInlineUnitAllowed(m.model,start,start+sel.length,name)).toBe(ok)
 })
})
