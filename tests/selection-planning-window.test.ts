import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel,blockWitnesses,type BlockModel} from '../editor/block-model'
import {selectionPlanningWindow,describeWindow} from '../editor/selection-planning-window'
import {selectionBlockTypes,selectionConversions,type Conversion} from '../editor/selection-conversion'
const req=createRequire(import.meta.url);req('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
const para=Array.from({length:46},(_,i)=>'Ordinary paragraph '+i+' with several complete sentences so that the page is large enough for scoped previews.')
function model(s:string){const r=buildBlockModel(s,7,render,true);expect(r.ok).toBe(true);return (r as {model:BlockModel}).model}
const descriptions=(choices:Conversion[])=>choices.map(({id,plan})=>[id,plan.start,plan.end,plan.expectedText])
describe('bounded selection previews compared with complete pinned-Lute commands',()=>{
 it.each([
  ['plain middle','An ordinary target paragraph','ordinary target',24],
  ['whole paragraph','An ordinary target paragraph','An ordinary target paragraph',24],
  ['mixed emphasis','Keep **marked** and plain text.','Keep **marked** and plain text.',23],
  ['complete list','- Apple\n- Apple\n- Banana','- Apple\n- Apple\n- Banana',21],
  ['nested list','- Parent\n  - nested one\n  - nested two\n- Next','nested one\n  - nested two',21],
  ['multiple roots','First target\n\nSecond target','First target\n\nSecond target',21],
  ['first root','Opening line','Opening line',0],
  ['last root','Closing line','Closing line',46],
  ['unicode','普通文字和强调文本','文字和强调',24],
 ] as const)('%s: buttons, source byte ranges and exact resulting text are equal',(_test,raw,part,at)=>{
  const source=[...para.slice(0,at),raw,...para.slice(at)].join('\n\n')
  const m=model(source),start=source.indexOf(part),pick={start,end:start+part.length}
  const w=selectionPlanningWindow(m,pick,render);expect(w).toBeDefined()
  if(!w)throw Error('unavailable')
  const local=selectionConversions(w.model,w.pick,render,'toolbar')
  const base=selectionConversions(m,pick,render,'toolbar')
  expect(descriptions(describeWindow(m,w,local))).toEqual(descriptions(base))
  const localTypes=selectionBlockTypes(w.model,w.pick,render)
  const all=selectionBlockTypes(m,pick,render)
  expect(w.types).toBe(true)
  expect(descriptions(describeWindow(m,w,localTypes))).toEqual(descriptions(all))
  for(const command of [...base,...all]){
   const one=selectionConversions(m,pick,render,'all',command.id).find(x=>x.id===command.id)??
    selectionBlockTypes(m,pick,render,[],false,command.id).find(x=>x.id===command.id)
   expect(one?.plan.expectedText).toEqual(command.plan.expectedText)
  }
 })
 it('retains global type-menu heading and alias checks outside the guarded selection',()=>{
  const source=['# Before',...para].join('\n\n'),m=model(source),i=source.indexOf(para[9])
  const w=selectionPlanningWindow(m,{start:i,end:i+7},render)
  expect(w).toBeDefined();expect(w?.types).toBe(false)
 })
 it.each(['[ref]: /notes','[^note]: aside','<aside>html</aside>'])('falls back if globally sensitive source is present: %s',ctx=>{
  const source=[...para,ctx].join('\n\n'),m=model(source),i=source.indexOf(para[8])
  expect(selectionPlanningWindow(m,{start:i,end:i+8},render)).toBeUndefined()
 })
 it('read-only literal fast path obtains identical spans and AST from duplicate plain paragraphs',()=>{
  const s=Array(80).fill('Duplicate paragraph').join('\r\n\r\n'),a=buildBlockModel(s,5,render),calls:string[]=[]
  const b=buildBlockModel(s,5,v=>{calls.push(v);return render(v)},true)
  expect(calls).toEqual([s]);expect(a.ok&&b.ok).toBe(true)
  if(a.ok&&b.ok){expect(a.model.blocks).toEqual(b.model.blocks);expect(blockWitnesses(a.model)).toEqual(blockWitnesses(b.model))}
 })
 it.each(['**bold**','***both***','**_italic_**','~~struck~~','\x60code\x60'])('post-format UI proves the original %s spelling in one full parse',raw=>{
  const source=[...para.slice(0,8),'Mixed '+raw+' inline',...para.slice(8)].join('\n\n'),calls:string[]=[]
  const ref=buildBlockModel(source,5,render),fast=buildBlockModel(source,5,v=>{calls.push(v);return render(v)},true)
  expect(calls).toEqual([source]);expect(ref.ok&&fast.ok).toBe(true)
  if(ref.ok&&fast.ok){expect(ref.model.blocks).toEqual(fast.model.blocks);expect(blockWitnesses(ref.model)).toEqual(blockWitnesses(fast.model))}
 })
 it('does not reuse independently parsed previews across mixed endings or managed content',()=>{
  const source=para.join('\r\n\r\n')+'\n\nextra',m=model(source),i=source.indexOf(para[5])
  expect(selectionPlanningWindow(m,{start:i,end:i+8},render)).toBeUndefined()
 })

})
