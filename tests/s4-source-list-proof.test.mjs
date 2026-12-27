import {beforeAll,describe,expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {inspectSourceList,planSourceList,sourceListProof} from '../editor/source-list-indent'
import {indentSourceArea} from '../editor/code-indent'
import {applySourceEdits} from '../editor/source-proof'
const req=createRequire(import.meta.url)
let lute,render
beforeAll(()=>{req('../node_modules/vditor/dist/js/lute/lute.min.js');lute=globalThis.Lute.New();render=s=>lute.RenderJSON(s)})
const locate=(source,token)=>source.lastIndexOf(token)+token.length
const oldApply=(source,plan)=>source.slice(0,plan.from)+plan.insert+source.slice(plan.to)
function shape(s){
 const rows=[]
 const walk=(node,depth)=>{
   if(node.Type==='NodeListItem'){
     depth++;let text=''
     const own=n=>{if(n.Type==='NodeList')return;if(n.Type==='NodeText')text+=n.Data??'';for(const child of n.Children??[])own(child)}
     own(node);rows.push([depth,text.trim()])
   }
   for(const child of node.Children??[])walk(child,depth)
 }
 walk(JSON.parse(render(s)),0);return rows
}
const area=(value,start,end=start,direction='none')=>({value,selectionStart:start,selectionEnd:end,selectionDirection:direction,readOnly:false,disabled:false,
 setRangeText:vi.fn(function(insert,from,to){this.value=this.value.slice(0,from)+insert+this.value.slice(to)}),
 setSelectionRange:vi.fn()})
describe('S4 verified compact-list leaf prefix edits keep existing S3 semantics',()=>{
 const rows=[
   {source:'- Parent\n- Child\n- End',token:'Ch',outdent:false,from:9,to:9,insert:'  ',expected:'- Parent\n  - Child\n- End',shape:[[1,'Parent'],[2,'Child'],[1,'End']]},
   {source:'1. Parent\n2. Child\n3. End',token:'Ch',outdent:false,from:10,to:11,insert:'   1',expected:'1. Parent\n   1. Child\n3. End',shape:[[1,'Parent'],[2,'Child'],[1,'End']]},
   {source:'1. Parent\n   1. Child\n2. End',token:'Ch',outdent:true,from:10,to:14,insert:'2',expected:'1. Parent\n2. Child\n2. End',shape:[[1,'Parent'],[1,'Child'],[1,'End']]},
   {source:'- Parent\n- Duplicate\n- Duplicate',token:'Duplicate',outdent:false,from:21,to:21,insert:'  ',expected:'- Parent\n- Duplicate\n  - Duplicate',shape:[[1,'Parent'],[1,'Duplicate'],[2,'Duplicate']]},
   {source:'- 前😀\r\n- 中😀后\r\n- 尾\r\n',token:'中😀',outdent:false,from:7,to:7,insert:'  ',expected:'- 前😀\r\n  - 中😀后\r\n- 尾\r\n',shape:[[1,'前😀'],[2,'中😀后'],[1,'尾']]},
   {source:'1. Parent\n1. Child\n1. End',token:'Ch',outdent:false,from:10,to:10,insert:'   ',expected:'1. Parent\n   1. Child\n1. End',shape:[[1,'Parent'],[2,'Child'],[1,'End']]},
   {source:'- A\n  - B\n  - Child\n- End',token:'Ch',outdent:false,from:12,to:12,insert:'  ',expected:'- A\n  - B\n    - Child\n- End',shape:[[1,'A'],[2,'B'],[3,'Child'],[1,'End']]}
 ]
 it.each(rows)('moves only the proven marker prefix in $source',c=>{
   const at=locate(c.source,c.token),probe=vi.fn(render)
   const plan=planSourceList(c.source,at,at,c.outdent,probe)
   expect(plan).toBeTruthy()
   const proof=sourceListProof(plan)
   expect(proof?.edit.proof.range).toEqual({start:c.from,end:c.to})
   expect(proof.edit.insert).toBe(c.insert)
   expect(proof.edit.proof.before).toBe(c.source.slice(c.from,c.to))
   expect(applySourceEdits(proof.snapshot,[proof.edit])).toEqual({ok:true,text:c.expected})
   expect(oldApply(c.source,plan)).toBe(c.expected)
   expect(shape(c.expected)).toEqual(c.shape)
   expect(shape(c.source).map(x=>x[1])).toEqual(c.shape.map(x=>x[1]))
   const text=area(c.source,at)
   expect(indentSourceArea(text,c.outdent,probe)).toBe(true)
   expect(text.value).toBe(c.expected)
   expect(text.setRangeText).toHaveBeenCalledExactlyOnceWith(c.insert,c.from,c.to,'preserve')
   expect(text.setSelectionRange).toHaveBeenCalledExactlyOnceWith(plan.start,plan.end,'none')
   expect(probe).not.toHaveBeenCalled() // real Lute only tests candidate structure, never called during plan
 })
 it('retains backward caret direction and exact character selection on the reduced write',()=>{
   const source='- Parent\n- Child😀\n- End',at=source.indexOf('Child'),end=source.indexOf('😀')+2
   const p=planSourceList(source,at,end,false,render)
   const text=area(source,at,end,'backward')
   expect(sourceListProof(p)).toBeTruthy()
   expect(indentSourceArea(text,false,render)).toBe(true)
   expect(text.setRangeText).toHaveBeenCalledExactlyOnceWith('  ',9,9,'preserve')
   expect(text.setSelectionRange).toHaveBeenCalledExactlyOnceWith(at+2,end+2,'backward')
   expect(text.value.slice(at+2,end+2)).toBe('Child😀')
 })
 it.each([
   ['- A\n-','END',false,'- A\n\n  -'],
   ['- A\n- [x] B','B',false,'- A\n  - [x] B'],
   ['- A\n- `B`','B',false,'- A\n  - `B`'],
   ['> - A\n> - B','B',false,'> - A\n>   - B'],
   ['- A\n- B\n  - C','B',false,'- A\n  - B\n    - C'],
   ['1. A\n5. B\n9. C','B',false,'1. A\n\n   5. B\n9. C'],
   ['- A\n  - B\n  - C','B',true,'- A\n- B\n  - C'],
   ['\x60\x60\x60md\nx\n\x60\x60\x60\n\n- A\n- B','B',false,'\x60\x60\x60md\nx\n\x60\x60\x60\n\n- A\n  - B'],
 ])('never advertises migrated proof for a prior S3 alternative: %s',(source,token,outdent,expected)=>{
   const at=token==='END'?source.length:locate(source,token),p=planSourceList(source,at,at,outdent,render)
   expect(p).toBeTruthy();expect(sourceListProof(p)).toBeUndefined();expect(oldApply(source,p)).toBe(expected)
   const text=area(source,at)
   expect(indentSourceArea(text,outdent,render)).toBe(true)
   expect(text.value).toBe(expected);expect(text.setRangeText).toHaveBeenCalledExactlyOnceWith(p.insert,p.from,p.to,'preserve')
 })
 it.each([
   ['~~~md\n\n- A\n- B\n\n~~~','B'],
   ['<!--\n\n- A\n- B\n\n-->','B'],
   ['| A | B |\n| - | - |\n| C | D |','B'],
   ['- A\n  -','END']
 ])('does not claim proof for literals/other syntax: %s',(source,token)=>{
   const at=token==='END'?source.length:locate(source,token)
   const c=inspectSourceList(source,at,at,false,render)
   expect(c.plan).toBeUndefined()
 })
 it('leaves conservative budget/no-op behavior and avoids added parser calls',()=>{
   const large=Array.from({length:700},(_,i)=>'- Item'+i+' '+ 'x'.repeat(91)).join('\n')
   const small=large.slice(0,large.indexOf('\n- Item600'))
   const probe=vi.fn(render)
   for(const [source,expected] of [[small,true],[large,false]]){
     const at=locate(source,'Item300'),c=inspectSourceList(source,at,at,false,probe)
     if(expected){expect(c.plan).toBeTruthy();expect(sourceListProof(c.plan)).toBeUndefined()}
     else expect(c).toMatchObject({plan:null,reason:'overBudget'})
   }
   expect(probe).not.toHaveBeenCalled()
   const far='~~~md\n\n'+'Plain prose.\n\n'.repeat(11000)+'- A\n- B\n\n~~~'
   const c=inspectSourceList(far,locate(far,'B'),locate(far,'B'),false,probe)
   expect(c).toMatchObject({plan:null,reason:'overBudgetUnverified'})
   expect(probe).not.toHaveBeenCalled()
 })
 it('rejects a stale live value or selection instead of applying an old proof or legacy mutation',()=>{
   const source='- Parent\n- Child',at=locate(source,'Ch')
   let reads=0
   const moved=area(source,at)
   Object.defineProperty(moved,'value',{get:()=>reads++===0?source:source+'!',configurable:true})
   expect(indentSourceArea(moved,false,render)).toBe(false)
   expect(moved.setRangeText).not.toHaveBeenCalled();expect(moved.setSelectionRange).not.toHaveBeenCalled()
   const shifted=area(source,at);reads=0
   Object.defineProperty(shifted,'selectionStart',{get:()=>reads++===0?at:at+1,configurable:true})
   expect(indentSourceArea(shifted,false,render)).toBe(false)
   expect(shifted.setRangeText).not.toHaveBeenCalled()
 })
})