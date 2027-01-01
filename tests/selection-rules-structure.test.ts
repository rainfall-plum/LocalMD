import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {planSelectionStructuralRules,structuralSelectionAfter,type StructuralRuleAction,type StructuralRow} from '../editor/selection-structural-rules'
import {prepareInlineRows,planRowFormatting} from '../editor/selection-conversion'
createRequire(import.meta.url)('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
const row=(index:number,item=-1,complete=true):StructuralRow=>({index,item,complete,start:0,end:1})
function plan(source:string,rows:StructuralRow[],action:StructuralRuleAction,cleared?:string){
 const m=buildBlockModel(source,1,render),n=cleared===undefined?undefined:buildBlockModel(cleared,1,render)
 if(!m.ok||n&&!n.ok)throw new Error('Invalid fixture')
 const parts=n&&prepareInlineRows(m.model,[{index:0,item:0,start:0,end:1,observed:'A'}])
 const proof=parts&&planRowFormatting(m.model,parts,'clear',render)
 return planSelectionStructuralRules(m.model,rows,action,render,n?.model,proof)
}
describe('logical-row structural selection rules',()=>{
 it('expands selected parent label to ordered item and retains descendants and untouched sibling',()=>{
  const s='- A\n  - B\n  - C\n- D'
  expect(plan(s,[row(0,0,false)],'ordered')?.expectedText).toBe('1. A\n   - B\n   - C\n\n- D')
 })
 it('converts nested sibling, retains parent and untouched sibling',()=>{
  const s='- A\n  - B\n  - C\n- D'
  expect(plan(s,[row(0,1,false)],'ordered')?.expectedText).toBe('- A\n  1. B\n\n  - C\n- D')
 })
 it('folds one selected parent once even if descendant selected',()=>{
  const s='- A\n  - B\n  - C\n- D'
  const a=plan(s,[row(0,0,false)],'fold')?.expectedText
  expect(a).toBe('- `lmd:toggle` 折叠标题\n  - A\n    - B\n    - C\n- D')
  expect(plan(s,[row(0,0,false),row(0,1)],'fold')?.expectedText).toBe(a)
 })
 it('expands partial first and last row endpoints to a contiguous two-item fold',()=>{
  const s='- Keep\n- Alpha\n- Beta\n- Tail'
  expect(plan(s,[{...row(0,1,false),start:2,end:5},{...row(0,2,false),end:2}],'fold')?.expectedText)
   .toBe('- Keep\n- `lmd:toggle` 折叠标题\n  - Alpha\n  - Beta\n- Tail')
  const bounded='Before\n\n- Alpha\n- Bravo\n- Tail\n\nAfter'
  expect(plan(bounded,[{...row(1,0,false),start:1,end:5},{...row(1,1,false),end:4}],'fold')?.expectedText)
   .toBe('Before\n\n- `lmd:toggle` 折叠标题\n  - Alpha\n  - Bravo\n- Tail\n\nAfter')
  const parent='Before\n\n- Alpha\n  - Beta\n  - Gamma\n- Tail\n\nAfter'
  expect(plan(parent,[{...row(1,0,false),start:1,end:4}],'fold')?.expectedText)
   .toBe('Before\n\n- `lmd:toggle` 折叠标题\n  - Alpha\n    - Beta\n    - Gamma\n- Tail\n\nAfter')
 })
 it('never wraps an unselected parent or skipped heading',()=>{
  expect(plan('- A\n  - B\n- C',[row(0,1),row(0,2)],'fold')).toBeUndefined()
  expect(plan('A\n\n# Skip\n\nC',[row(0),row(1),row(2)],'fold')).toBeUndefined()
 })
 it('converts paragraphs with skipped heading and no source loss',()=>{
  expect(plan('A\n\n# Skip\n\n**C**',[row(0,-1,false),row(1),row(2,-1,false)],'bullet')?.expectedText).toBe('- A\n\n# Skip\n\n- **C**')
 })
 it('converts consecutive paragraphs while maintaining one list',()=>{
  expect(plan('A\n\nB',[row(0,-1,false),row(1,-1,false)],'ordered')?.expectedText).toBe('1. A\n\n1. B')
 })
 it('converts adjacent selected paragraph and same-type list without dropping untouched items',()=>{
  const rows=[row(0,-1,false),row(1,0,false)]
  expect(plan('A\n\n- B\n- C',rows,'bullet')?.expectedText).toBe('- A\n\n- B\n- C')
  expect(plan('A\n\n1. B\n2. C',rows,'ordered')?.expectedText).toBe('1. A\n\n1. B\n2. C')
 })
 it('clears selected parent into paragraph and promotes only unselected descendants',()=>{
  const s='- A\n  - B\n  - C\n- D'
  expect(plan(s,[row(0,0)],'clear')?.expectedText).toBe('A\n\n- B\n- C\n- D')
  expect(plan(s,[row(0,0),row(0,1),row(0,2)],'clear')?.expectedText).toBe('A\n\nB\n\nC\n\n- D')
 })
 it('combines separately proved inline+structural clear into one original edit',()=>{
  const s='- **A**\n  - B\n- C'
  const p=plan(s,[row(0,0)],'clear','- A\n  - B\n- C')
  expect(p?.baseText).toBe(s);expect(p?.expectedText).toBe('A\n\n- B\n- C')
  expect(p&&s.slice(0,p.start)+p.replacement+s.slice(p.end)).toBe(p?.expectedText)
  expect(p&&structuralSelectionAfter(p,render)).toMatchObject({start:0,end:1})
 })
 it('maps exact original descendant label offsets through a parent conversion',()=>{
  const s='- AAA\n  - BBB\n- D',p=plan(s,[{...row(0,0,false),start:1,end:2}], 'ordered')!
  const span=structuralSelectionAfter(p,render)
  expect(span&&p.expectedText.slice(span.start,span.end)).toBe('A')
  expect(span?.start).toBe(4)
 })
 it('maps a folded list child without searching repeated label text',()=>{
  const s='- AAA\n- AAA',p=plan(s,[{...row(0,0,false),start:1,end:2}], 'fold')!
  const span=structuralSelectionAfter(p,render)
  expect(span&&p.expectedText.slice(span.start,span.end)).toBe('A')
  expect(span?.start).toBe(p.expectedText.indexOf('AAA')+1)
 })
 it('rejects partial structural clear and preserves task state except explicitly clearing a complete task',()=>{
  const s='- [x] A\n  - B\n- [ ] C'
  expect(plan(s,[row(0,0,false)],'clear')).toBeUndefined()
  expect(plan(s,[row(0,0)],'ordered')).toBeUndefined()
  expect(plan(s,[row(0,0)],'clear')?.expectedText).toBe('A\n\n- B\n\n- [ ] C')
 })
})
