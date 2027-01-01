import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {clearLeafPlan,selectionClearFormat,prepareInlineRows,planRowFormatting,rowSelectionAfter,rowFormattingPressed,type RowAction,type InlineRowPick,type Pick} from '../editor/selection-conversion'
const req=createRequire(import.meta.url);req('vditor/dist/js/lute/lute.min.js')
const lute=(globalThis as unknown as {Lute:{New:()=>{RenderJSON:(s:string)=>string}}}).Lute.New()
const render=(s:string)=>lute.RenderJSON(s)
function prep(md:string,pick:Pick|InlineRowPick[]){
 const m=buildBlockModel(md,4,render)
 if(!m.ok)return
 const parts=prepareInlineRows(m.model,pick);return parts?{m:m.model,parts}:undefined
}
function run(md:string,pick:Pick|InlineRowPick[],op:RowAction){
 const context=prep(md,pick);if(!context)return
 const {m,parts}=context
 const menu=planRowFormatting(m,parts,op,render,true),commit=planRowFormatting(m,parts,op,render)
 expect(menu?.expectedText).toBe(commit?.expectedText)
 if(commit&&menu)return {commit,parts}
}
const ops=[['bold','**'],['italic','*'],['strike','~~']] as const
const span=(source:string,from:string,to:string):Pick=>({start:source.indexOf(from),end:source.lastIndexOf(to)+to.length})
const dom=(index:number,text:string,start=0,end=text.length,item=-1,cell?:{row:number;column:number}):InlineRowPick=>({index,item,cell,observed:text,start,end})
describe('contiguous exact segmented formatting',()=>{
 for(let level=1;level<=6;level++)it.each(ops)('H'+level+' partial is preserved while paragraph and OL produce one exact edit with %s',(op,mark)=>{
  const h='#'.repeat(level),s=h+' Alfa\n\nBody\n\n4. Charlie\n4. Tail',a=s.indexOf('lfa'),b=s.indexOf('Charlie')+4
  const expected=h+' Alfa\n\n'+mark+'Body'+mark+'\n\n4. '+mark+'Char'+mark+'lie\n4. Tail'
  const source=run(s,{start:a,end:b},op),rich=run(s,[dom(0,'Alfa',1),dom(1,'Body'),dom(2,'Charlie',0,4,0)],op)
  expect(source?.commit.expectedText).toBe(expected);expect(rich?.commit.expectedText).toBe(expected)
  const selected=rowSelectionAfter(source!.commit,{start:a,end:b})!
  expect(expected.slice(selected.start,selected.end)).toBe('lfa\n\n'+mark+'Body'+mark+'\n\n4. '+mark+'Char')
 })
 it.each(ops)('table header/body, empty slots, alignment, padding & surrounding bytes: %s',(op,mark)=>{
  const table='| First   |  Last |\r\n| :---- | ---: |\r\n| Alpha |       |\r\n| C     | Omega |'
  const s='Before\r\n\r\n'+table+'\r\n\r\nAfter\r\n'
  const expected=s.replace('irst',mark+'irst'+mark).replace('Last',mark+'Last'+mark).replace('Alpha',mark+'Alpha'+mark).replace(' C ', ' '+mark+'C'+mark+' ').replace('Omeg',mark+'Omeg'+mark)
  const d=[dom(1,'First',1,5,-1,{row:0,column:0}),dom(1,'Last',0,4,-1,{row:0,column:1}),dom(1,'Alpha',0,5,-1,{row:1,column:0}),dom(1,'C',0,1,-1,{row:2,column:0}),dom(1,'Omega',0,4,-1,{row:2,column:1})]
  expect(run(s,span(s,'irst','Omeg'),op)?.commit.expectedText).toBe(expected)
  expect(run(s,d,op)?.commit.expectedText).toBe(expected)
  expect(prep(s,[d[0],...d.slice(2)])).toBeUndefined()
  expect(prep(s,[d[0],{...d[1],end:3},...d.slice(2)])).toBeUndefined()
 })
 it('does not change any row delimiter, cell anchor, list indentation, or checkbox while clearing marks',()=>{
  const s='1. **A**\n   - [x] **n**\n\n| L | R |\n| :-- | :-: |\n| **B** | **C** |'
  expect(run(s,{start:0,end:s.length},'clear')?.commit.expectedText).toBe(s.replaceAll('**',''))
 })
 it('does not claim success if markers exist only on part of the range; toggles once per leaf',()=>{
  const s='## **A**\n\nB',sel={start:0,end:s.length},c=prep(s,sel)!
  expect(rowFormattingPressed(c.parts,'bold')).toBe(false)
  const r=run(s,sel,'bold')!.commit.expectedText;expect(r).toBe('## **A**\n\n**B**')
  expect(rowFormattingPressed(prep(r,{start:0,end:r.length})!.parts,'bold')).toBe(true)
  expect(run(r,{start:0,end:r.length},'bold')!.commit.expectedText).toBe('## **A**\n\nB')
 })
 it.each([
  ['# A\n\n---\n\nB','A','B'],['### Heading ##\n\nB','Heading','B'],
  ['Title\n===\n\nB','Title','B'],['- Parent\n\n  Second\n- Next','Parent','Next'],
  ['# A\n\n| L | R |\n| -- | -- |\n| A |\n\nB','#','B'],
  ['# A\n\n| L | R |\n| -- | -- |\n| A | B | C |\n\nB','#','B'],
  ['# A\n\n| L | R |\n| -- | -- |\n| A\\|B | C |\n\nB','#','B'],
  ['# A\n\n| L | R |\n| -- | -- |\n| `A|B` | C |\n\nB','#','B'],
  ['# A\n\n- `lmd:toggle` Z\n  - Hidden\n\nB','#','B'],
 ])('rejects entire unsupported selection, not just its middle: %s',(s,a,b)=>{
  expect(run(s,span(s,a,b),'bold')).toBeUndefined()
 })
 // Updated interaction rules now admit verified link text, skip inline
 // code, and preserve simple quote containers; the complete range and raw
 // source still have to prove exact. Do not weaken the neighboring refusals.
 it('formats partial link labels and list suffixes without touching destination or structure',()=>{
  const s='- [Alpha](link.md)\n- Beta',expected='- [A**lpha**](link.md)\n- **Bet**a'
  expect(run(s,span(s,'lpha','Bet'),'bold')?.commit.expectedText).toBe(expected)
  expect(run(s,[dom(0,'Alpha',1,5,0),dom(0,'Beta',0,3,1)],'bold')?.commit.expectedText).toBe(expected)
  expect(prep(s,{start:s.indexOf('link.md')+1,end:s.length})).toBeUndefined()
 })
 it('skips an inline-code label without adding any marks to its literal',()=>{
  const s='- `Alpha`\n- Beta',expected='- `Alpha`\n- **Bet**a'
  expect(run(s,span(s,'lpha','Bet'),'bold')?.commit.expectedText).toBe(expected)
  expect(run(s,[dom(0,'Alpha',1,5,0),dom(0,'Beta',0,3,1)],'bold')?.commit.expectedText).toBe(expected)
  expect(run(s,span(s,'lpha','lpha'),'bold')).toBeUndefined()
 })
 it('preserves heading and quote markers in a verified heterogeneous selection',()=>{
  const s='# A\n\n> L\n\nB',expected='# A\n\n> **L**\n\n**B**'
  const q={...dom(1,'L'),path:[0]}
  expect(run(s,span(s,'#','B'),'bold')?.commit.expectedText).toBe(expected)
  expect(run(s,[dom(0,'A'),q,dom(2,'B')],'bold')?.commit.expectedText).toBe(expected)
  expect(prep(s,[dom(0,'A'),{...q,path:[1]},dom(2,'B')])).toBeUndefined()
  expect(prep(s,[dom(0,'A'),dom(2,'B')])).toBeUndefined()
 })
 it('retains single-heading formatting without enabling cross-heading-only ranges',()=>{
  const s='# A\n\n## B'
  expect(run(s,span(s,'A','A'),'bold')?.commit.expectedText).toBe('# **A**\n\n## B')
  expect(run(s,span(s,'A','B'),'bold')).toBeUndefined()
 })
 it('rejects an elided whole middle root even if endpoints and visible words repeat',()=>{
  const s='First\n\n# Same\n\n- Same\n\nLast'
  expect(prep(s,[dom(0,'First'),dom(3,'Last')])).toBeUndefined()
  expect(prep(s,[dom(1,'Same'),dom(3,'Last')])).toBeUndefined()
 })
 it('rejects glyph and syntax-only endpoints and leaves zero length seams untouched',()=>{
  const s='A e\u0301\n\nB 👩‍💻'
  expect(prep(s,{start:3,end:s.length})).toBeUndefined()
  expect(prep(s,{start:s.indexOf('👩')+1,end:s.length})).toBeUndefined()
  const m='# A\n\n**B**';expect(prep(m,{start:0,end:m.indexOf('B')})).toBeUndefined()
  expect(run(m,{start:0,end:m.indexOf('**B')},'italic')?.commit.expectedText).toBe('# *A*\n\n**B**')
 })
 it('enforces 128 distinct leaves including for rich selections',()=>{
  for(const n of [127,128,129]){
   const s=Array.from({length:n},(_,i)=>'- R'+i).join('\n')
   expect(!!prep(s,{start:0,end:s.length})).toBe(n<=128)
  }
 })
 it('keeps repeated table identities and unchanged Data; one final candidate parse',()=>{
  const t='| P | Q |\n| :- | -: |\n| A | B |',s=t+'\n\n'+t
  const c=prep(s,[dom(1,'A',0,1,-1,{row:1,column:0}),dom(1,'B',0,1,-1,{row:1,column:1})])!
  const calls:string[]=[];const commit=planRowFormatting(c.m,c.parts,'bold',v=>{calls.push(v);return render(v)})
  expect(commit?.expectedText).toBe(t+'\n\n'+t.replace(' A ',' **A** ').replace(' B ',' **B** '))
  expect(calls).toEqual([commit?.expectedText])
 })
})
describe('regular table/checkbox boundary controls',()=>{
 it.each(ops)('one partial cell keeps other cells, separators, alignment and padding verbatim for %s',(op,mark)=>{
  const s='|  Head  | RHS  |\n|:--|--:|\n|  Prefix Label Z    |  X   |'
  const c=run(s,span(s,'Label','Label'),op)!.commit
  expect(c.expectedText).toBe(s.replace('Label',mark+'Label'+mark))
  const d=dom(0,'Prefix Label Z',7,12,-1,{row:1,column:0})
  expect(run(s,[d],op)!.commit.expectedText).toBe(c.expectedText)
 })
 it('explicitly proves redundant NodeTable.Data; cannot bless canonical padding or an altered cell alignment',()=>{
  const s='| A   | B |\n| :--- | ---: |\n| K  | L |',args=prep(s,span(s,'K','L'))!
  for(const alter of ['source','cell','shape']){
   const result=planRowFormatting(args.m,args.parts,'italic',source=>{
    const doc=JSON.parse(render(source)),table=doc.Children[0]
    if(alter==='source')table.Data=table.Data.replace('A   |','A |')
    else if(alter==='cell')table.Children[1].Children[1].TableCellAlign=1
    else table.Children[1].Children.pop()
    return JSON.stringify(doc)
   })
   expect(result).toBeUndefined()
  }
 })
 it.each(['[ ]','[X]','[x]'])('preserves original task marker %s and mandatory separator',state=>{
  const s='- '+state+' Zebra\n\n# Header',a=s.indexOf('Zebra')
  expect(run(s,{start:a,end:s.length},'bold')?.commit.expectedText).toBe('- '+state+' **Zebra**\n\n# Header')
 })
 it('single cell inside a duplicate table cannot be substituted by a numerically adjacent invalid column',()=>{
  const s='| A | B |\n| --- | --- |\n| A | B |'
  expect(prep(s,[dom(0,'A',0,1,-1,{row:0,column:2})])).toBeUndefined()
 })
 it('requires visible targets in every touched supported leaf; formatting syntax only is not a formatting-enabled selection',()=>{
  const s='**ABC**\n\n# End'
  expect(prep(s,{start:0,end:2})).toBeUndefined()
  expect(run(s,span(s,'End','End'),'clear')).toBeUndefined()
 })
})

describe('source lexical boundaries excluded from visible signatures',()=>{
 it('refuses a selection starting inside a link URL despite a visible suffix in the same line',()=>{
  const md='Plain [Link](secret.md) tail\n\n# Head'
  expect(prep(md,{start:md.indexOf('secret')+2,end:md.length})).toBeUndefined()
 })
 it('refuses half of an emphasis delimiter even when subsequent characters could otherwise be formatted',()=>{
  const md='**Alpha** tail\n\nOther'
  expect(prep(md,{start:1,end:md.length})).toBeUndefined()
  expect(prep(md,{start:3,end:md.indexOf('** tail')+1})).toBeUndefined()
 })
})

describe('single-label clear preserves opaque identity independent of per-character marks',()=>{
 it.each(['[Alpha](note.md)','`Alpha`','**[Alpha](note.md)**','**`Alpha`**'])('keeps entire explicit single opaque label clear, refuses partial: %s',token=>{
  const md='Prefix '+token+' next [Alpha](other.md)',a=md.indexOf('Alpha')
  expect(clearLeafPlan(md,0,a+1,a+4,render)).toBeUndefined()
  expect(clearLeafPlan(md,0,a,a+5,render)?.plan.expectedText).toBe('Prefix Alpha next [Alpha](other.md)')
  const m=buildBlockModel(md,0,render);if(!m.ok)throw Error('fixture')
  expect(selectionClearFormat(m.model,0,{start:a+1,end:a+4},render)).toBeUndefined()
  expect(selectionClearFormat(m.model,0,{start:a,end:a+5},render)?.plan.expectedText).toBe('Prefix Alpha next [Alpha](other.md)')
 })
 it('retains substring clear of a non-opaque style while unrelated link/code remain exactly unchanged',()=>{
  const md='**Alpha** [dup](x) `dup`',a=md.indexOf('Alpha')+1
  expect(clearLeafPlan(md,0,a,a+3,render)?.plan.expectedText).toBe('**A**lph**a** [dup](x) `dup`')
 })
})
