// Exercise the pinned parser's AST, not wire examples or an HTML approximation.
import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {selectionConversions} from '../editor/selection-conversion'
const req=createRequire(import.meta.url);req('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
function actions(s:string,a:number,b:number){const r=buildBlockModel(s,3,render);if(!r.ok)return [];return selectionConversions(r.model,{start:a,end:b},render)}
function convert(s:string,from:string,to:string,id:string){
 const a=s.indexOf(from),b=s.lastIndexOf(to)+to.length
 if(a<0||b<a)throw Error('bad fixture')
 return actions(s,a,b).find(x=>x.id===id)?.plan.expectedText
}
describe('contextual source conversion',()=>{
 it.each(['-','+','*'])('keeps %s bullets, order, child and unrelated siblings verbatim',mark=>{
  const rows=['One','Two','Three','Four'];const body=rows.map(x=>mark+' '+x).join('\n').replace(mark+' Two',mark+' Two\n  '+mark+' **descendant**')
  const source=mark+' Before\n'+body+'\n'+mark+' After'
  expect(convert(source,'One','Four','fold')).toBe(mark+' Before\n'+mark+' `lmd:toggle` 折叠标题\n'+body.split('\n').map(x=>'  '+x).join('\n')+'\n'+mark+' After')
 })
 it('mouse-selected labels of four separate list roots keep all four lists',()=>{
  const s='- Alpha\n\n* Beta\n\n+ Gamma\n\n- Delta'
  expect(convert(s,'Alpha','Delta','fold')).toBe('- `lmd:toggle` 折叠标题\n\n  - Alpha\n\n  * Beta\n\n  + Gamma\n\n  - Delta')
  expect(convert(s,'pha','Delta','fold')).toBeUndefined()
 })
 it('wraps a complete ordered list without converting its authored numbering',()=>{
  const s='5. Alpha\n6. Beta';expect(convert(s,'Alpha','Beta','fold')).toBe('- `lmd:toggle` 折叠标题\n\n  5. Alpha\n  6. Beta')
 })
 it('refuses partial ordered list rather than silently splitting its numbering',()=>{
  const s='4. Preserve\n5. Alpha\n6. Beta';expect(convert(s,'Alpha','Beta','fold')).toBeUndefined()
 })
 it('supports nested unordered groups, preserving ancestors and actual depth',()=>{
  const s='- Parent\n  - A\n  - B\n    - C\n  - D\n- Tail'
  expect(convert(s,'  - A','- D','fold')).toBe('- Parent\n  - `lmd:toggle` 折叠标题\n    - A\n    - B\n      - C\n    - D\n- Tail')
 })
 it('never grabs an unselected parent',()=>{
  const s='- Keep\n  - Inner\n- Outside';expect(convert(s,'Inner','Outside','fold')).toBeUndefined()
 })
 it('rejects folding an unselected branch after the last selected label',()=>{
  const s='- A\n- B\n  - Hidden child';expect(convert(s,'A','B','fold')).toBeUndefined()
 })
 it('wrapper is separate from the four original paragraphs/list entries',()=>{
  const s='文档一\n\n文档二';expect(convert(s,'文档一','文档二','fold')).toBe('- `lmd:toggle` 折叠标题\n\n  文档一\n\n  文档二')
 })
 it('mixed paragraphs and list roots preserve visible structural children',()=>{
  const s='p\n\n- a\n- b';expect(convert(s,'p','b','fold')).toBe('- `lmd:toggle` 折叠标题\n\n  p\n\n  - a\n  - b')
 })
 it('retains inline markup, no first item used as fold title',()=>{
  const s='- **Alpha**\n- [Beta](q.md)\n- `Gamma`';expect(convert(s,'**Alpha','`Gamma`','fold')).toBe('- `lmd:toggle` 折叠标题\n  - **Alpha**\n  - [Beta](q.md)\n  - `Gamma`')
 })
 it('allows selecting ordinary siblings inside a proven fold',()=>{
  const s='- `lmd:toggle` Group\n  - A\n  - B';expect(convert(s,'  - A','B','fold')).toBe('- `lmd:toggle` Group\n  - `lmd:toggle` 折叠标题\n    - A\n    - B')
 })
 it.each(['<!-- localmd:toc:start -->\n\n- A\n- B\n\n<!-- localmd:toc:end -->','<!-- localmd:directory-index-v1 -->\n\n- A\n- B','```txt\n- A\n- B\n```','> - A\n> - B'])('recognizes protected or unrelated syntax',s=>{
  expect(convert(s,'- A','B','fold')).toBeUndefined()
 })
 it('wraps plain selected text without a synthetic inline language',()=>{
  expect(convert('命令 echo 完成','echo','echo','inline')).toBe('命令 `echo` 完成')
 })
 it('does not flatten annotations inside selected inline markup',()=>{
  expect(convert('a **important** word','important','important','inline')).toBeUndefined()
 })
 it('plain nested list labels map to their literal Markdown offset',()=>{
  const s='- Parent\n  - Before 代码 After\n    - Keep';expect(convert(s,'代码','代码','inline')).toBe(s.replace('代码','`代码`'))
 })
 it('an already styled H3 is not offered as an H3 action',()=>{
  expect(convert('### Title','Title','Title','heading')).toBeUndefined()
 })
 it('whole paragraphs → txt retains blank lines and spelling',()=>{
  const s='Sentinel\n\nA **bold**\n\nB\n\nTail';expect(convert(s,'A **','B','fence')).toBe('Sentinel\n\n```txt\nA **bold**\n\nB\n```\n\nTail')
 })
 it('does not split a surrogate pair or infer a stale selection',()=>{
  const s='😀 end';for(const [a,b] of [[1,3],[-1,2],[5,4],[0,127]])expect(actions(s,a,b)).toEqual([])
 })
})
