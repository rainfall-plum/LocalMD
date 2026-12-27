import {expect,it,describe,vi,beforeAll} from 'vitest'
import {createRequire} from 'node:module'
import {inspectSourceList,planSourceList} from '../editor/source-list-indent'
import {readSourceEditContext} from '../editor/edit-context-source'
import {decideSourceIndent,indentSourceArea} from '../editor/code-indent'
import {decisionConsumes} from '../editor/edit-command'
const require=createRequire(import.meta.url)
let lute,render
beforeAll(()=>{require('../node_modules/vditor/dist/js/lute/lute.min.js');lute=globalThis.Lute.New();render=s=>lute.RenderJSON(s)})
function items(source){
  const out=[]
  function walk(n,depth){
    if(n.Type==='NodeListItem'){
      depth++
      const text=[]
      const direct=x=>{if(x.Type==='NodeList')return;if(x.Type==='NodeText'||x.Type==='NodeTaskListItemMarker'||x.Type==='NodeCodeSpanContent')text.push(x.Data??'');for(const c of x.Children??[])direct(c)}
      direct(n);out.push([depth,text.join('').trim()])
    }
    for(const c of n.Children??[])walk(c,depth)
  }
  walk(JSON.parse(render(source)),0)
  return out
}
function types(source,type){
 const find=n=>(n.Type===type?1:0)+(n.Children??[]).reduce((sum,c)=>sum+find(c),0)
 return find(JSON.parse(render(source)))
}
const mark=(source,token)=>token==='END'?source.length:source.lastIndexOf(token)+token.length
const move=(source,token,outdent=false,endToken,at=mark(source,token))=>{
  const end=endToken===undefined?at:mark(source,endToken)
  const plan=planSourceList(source,at,end,outdent,render)
  expect(plan).toBeTruthy()
  return {plan,text:source.slice(0,plan.from)+plan.insert+source.slice(plan.to)}
}
describe('S3 explicit source-list structure uses real Lute, not string-only expectations',()=>{
 it.each(['-','- ','1.','1. ','1)','+','*'])('keeps isolated root empty marker %s a structural no-op',source=>{
   expect(items(source)).toEqual([[1,'']])
   for(const outdent of [false,true]){
     const c=readSourceEditContext(source,source.length,source.length,'none',outdent,render)
     expect(c.plan).toBeNull()
     expect(decideSourceIndent(source,c,outdent)).toEqual({kind:'noOp',owner:'list',reason:'structuralBoundary',consume:true})
   }
 })
 it.each([
   ['- A\n-','- A\n\n  -'],['- A\n- ','- A\n\n  - '],['1. A\n2.','1. A\n\n   1.'],
   ['- A\r\n- \r\n','- A\r\n\r\n  - \r\n'],['- A\n  - B\n-','- A\n  - B\n  -'],
   ['-\n- B','-\n  - B'],['1.\n2. B','1.\n   1. B'],
 ])('indents a real empty row or beneath a real empty parent: %s',(source,expected)=>{
   const at=source.endsWith('\r\n')?source.length-2:source.length
   const {text,plan}=move(source,'END',false,undefined,at)
   expect(text).toBe(expected)
   expect(items(text).length).toBe(items(source).length)
   expect(types(text,'NodeHeading')).toBe(0);expect(types(text,'NodeCodeBlock')).toBe(0)
   expect(items(text).at(-1)[0]).toBe(2)
   expect(plan.start).toBe(expected.endsWith('\r\n')?expected.length-2:expected.length)
 })
 it.each(['-\n\n- B','1.\n\n2. B','05.\n\n6. B','> -\n>\n> - B'])('does not remove author blank to fabricate an empty parent child: %s',source=>{
   expect(planSourceList(source,source.length,source.length,false,render)).toBeNull()
   expect(items(source)).toHaveLength(2)
   expect(items(source).at(-1)[0]).toBe(1)
 })
 it.each([
   ['- A\n  -','NodeHeading'],['1. A\n   2.','NodeSoftBreak'],
   ['- A\n  - B\n    -','NodeHeading'],['1. A\n   5. B','NodeSoftBreak'],
   ['05.\n\n    1. B','NodeCodeBlock']
 ])('does not guess a child when Lute recognizes %s as a different construct',(source,type)=>{
   expect(types(source,type)).toBeGreaterThan(0)
   expect(planSourceList(source,source.length,source.length,true,render)).toBeUndefined()
 })
 it('recognizes an intentionally loose empty child again on outdent without deleting its separator',()=>{
   const s='- A\n\n  -', {text,plan}=move(s,'END',true)
   expect(text).toBe('- A\n\n-');expect(items(text)).toEqual([[1,'A'],[1,'']]);expect(plan.start).toBe(text.length)
   const deep='- A\n  - B\n  -',nested=move(deep,'END').text
   expect(nested).toBe('- A\n  - B\n\n    -')
   expect(items(nested)).toEqual([[1,'A'],[2,'B'],[3,'']])
   expect(move(nested,'END',true).text).toBe('- A\n  - B\n\n  -')
 })
 it.each(['[ ]','[x]','[X]','[ ] ','[x] '])('retains bare checkbox-like text and any author trailing space: %s',marker=>{
   const s='- [ ] First\n- '+marker, {text,plan}=move(s,'END')
   expect(text).toBe('- [ ] First\n  - '+marker)
   expect(plan.start).toBe(text.length)
   expect(items(text)).toEqual([[1,'[ ] First'],[2,marker.trim()]])
   expect(types(text,'NodeTaskListItemMarker')).toBe(1) // only the real text-labelled task
 })
 it('preserves quoted prefix, parentage, suffix and bare empty child with explicit quoted separator',()=>{
   for(const prefix of ['> ','> > ']){
     const s='PRE\n\n'+prefix+'- A\n'+prefix+'- B\n\nTAIL'
     const {text}=move(s,'B')
     expect(text).toBe('PRE\n\n'+prefix+'- A\n'+prefix+'  - B\n\nTAIL')
     expect(items(text)).toEqual([[1,'A'],[2,'B']])
     expect(types(text,'NodeBlockquote')).toBe(prefix==='> '?1:2)
     const c=readSourceEditContext(s,mark(s,'B'),mark(s,'B'),'none',false,render)
     expect(c.items.quoteDepth).toBe(prefix.length/2);expect(c.ancestors).toEqual(Array(prefix.length/2).fill('quote'))
     const empty=prefix+'- A\n'+prefix+'-',next=move(empty,'END').text
     expect(next).toBe(prefix+'- A\n'+prefix.trimEnd()+'\n'+prefix+'  -')
     expect(items(next)).toEqual([[1,'A'],[2,'']])
     expect(move(next,'END',true).text).toBe(prefix+'- A\n'+prefix.trimEnd()+'\n'+prefix+'-')
   }
 })
 it('preserves authored numbering and only adds required list separator, not renumbering unrelated text',()=>{
   const normal=move('1. A\n2. B\n3. C','B').text
   expect(normal).toBe('1. A\n   1. B\n3. C');expect(items(normal)).toEqual([[1,'A'],[2,'B'],[1,'C']])
   const skipped=move('1. A\n5. B\n9. C','B').text
   expect(skipped).toBe('1. A\n\n   5. B\n9. C');expect(items(skipped)).toEqual([[1,'A'],[2,'B'],[1,'C']])
   expect(lute.Md2HTML(skipped)).toContain('<ol start="5">')
   const mixed=move('1. A\n2. B\n99. C','B').text;expect(mixed).toBe('1. A\n   1. B\n99. C')
   const repeat=move('1. A\n1. B\n1. C','B',false,'C').text
   expect(repeat).toBe('1. A\n   1. B\n   1. C');expect(items(repeat)).toEqual([[1,'A'],[2,'B'],[2,'C']])
   const range=move('1. A\n5. B\n6. C\n9. D','B',false,'C').text
   expect(range).toBe('1. A\n\n   5. B\n   6. C\n9. D');expect(items(range)).toEqual([[1,'A'],[2,'B'],[2,'C'],[1,'D']])
 })
 it('keeps unselected adopted ordered/empty tails real children rather than soft lines or headings',()=>{
   const t='1. A\n   1. B\n   2. C',next=move(t,'B',true)
   expect(next.text).toBe('1. A\n2. B\n\n   2. C')
   expect(items(next.text)).toEqual([[1,'A'],[1,'B'],[2,'C']])
   const u='- A\n  - B\n  -',empty=move(u,'B',true).text
   expect(empty).toBe('- A\n- B\n\n  -');expect(items(empty)).toEqual([[1,'A'],[1,'B'],[2,'']])
 })
 it('70k confirmed root list is consumed without a literal Tab, but long fenced code remains native',()=>{
   const list=Array.from({length:700},(_,i)=>'- Item'+i+' '+ 'x'.repeat(91)).join('\n')
   const source='~~~md\n\n'+list+'\n\n~~~',at=list.indexOf('Item300')+4
   const probe=vi.fn(render)
   const c=readSourceEditContext(list,at,at,'none',false,probe)
   expect(c).toMatchObject({reason:'overBudget',plan:null,confidence:'overBudget'})
   expect(probe).not.toHaveBeenCalled()
   const d=decideSourceIndent(list,c,false);expect(d.kind).toBe('noOp');expect(decisionConsumes(d)).toBe(true)
   const a=source.indexOf('Item300')+4,unknown=readSourceEditContext(source,a,a,'none',false,probe)
   expect(unknown).toMatchObject({reason:'overBudget',plan:undefined})
   expect(decideSourceIndent(source,unknown,false)).toMatchObject({kind:'mutation',owner:'source',plan:{insert:'\t'}})
   expect(probe).toHaveBeenCalledTimes(1)
   expect(probe.mock.calls[0][0].length).toBeLessThanOrEqual(131072)
 })
 it('records real Lute conversion boundary instead of claiming empty child round-trip fidelity',()=>{
   const s='- A\n\n  -'
   expect(items(s)).toEqual([[1,'A'],[2,'']])
   for(const [to,from] of [['VditorDOM2Md','Md2VditorDOM'],['VditorIRDOM2Md','Md2VditorIRDOM']]){
     const normalized=lute[to](lute[from](s))
     expect(items(normalized)).toEqual([[1,'A']]) // unrelated S4 format-protection/remap contract
   }
 })
 it('keeps the command executor singular and rejects a read-only field',()=>{
   const area={value:'- A\n- B',selectionStart:7,selectionEnd:7,selectionDirection:'none',readOnly:true,disabled:false,setRangeText:vi.fn(),setSelectionRange:vi.fn()}
   expect(indentSourceArea(area,false,render)).toBe(false)
   expect(area.setRangeText).not.toHaveBeenCalled()
 })
})
