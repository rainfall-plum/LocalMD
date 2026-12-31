// Exercise the pinned parser's AST, not wire examples or an HTML approximation.
import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {selectionConversions,selectionBlockTypes,proveSelectionFoldProjection,selectionClearFormat,clearLeafPlan,prepareInlineRows,planRowFormatting,planPlainListExit,type RowAction} from '../editor/selection-conversion'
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
  expect(convert(s,'pha','Delta','fold')).toBe('- `lmd:toggle` 折叠标题\n\n  - Alpha\n\n  * Beta\n\n  + Gamma\n\n  - Delta')
 })
 it('wraps a complete ordered list without converting its authored numbering',()=>{
  const s='5. Alpha\n6. Beta';expect(convert(s,'Alpha','Beta','fold')).toBe('- `lmd:toggle` 折叠标题\n\n  5. Alpha\n  6. Beta')
 })
 it('preserves authored ordinals in partial ordered list splits',()=>{
  const s='4. Preserve\n5. Alpha\n6. Beta';expect(convert(s,'Alpha','Beta','fold')).toBe('4. Preserve\n\n- `lmd:toggle` 折叠标题\n\n  5. Alpha\n  6. Beta')
 })
 it('splits repeated authored 1. markers without confusing display ordinals and source',()=>{
  const md='1. Before\n1. Alpha\n1. Beta\n1. Tail'
  expect(convert(md,'Alpha','Beta','fold')).toBe('1. Before\n\n- `lmd:toggle` 折叠标题\n\n  1. Alpha\n  1. Beta\n\n1. Tail')
 })
 it('splits nested ordered siblings without losing before and after items',()=>{
  const s='- Parent\n  1. Keep\n  2. Alpha\n  3. Beta\n  4. Tail';
  expect(convert(s,'pha','Bet','fold')).toBe('- Parent\n  1. Keep\n\n  - `lmd:toggle` 折叠标题\n\n    2. Alpha\n    3. Beta\n\n  4. Tail')
 })
 it('copies verified list-wide numbering preference to new split groups',()=>{
  const s='- Parent\n  1. Keep <!-- localmd:ol:a -->\n  2. Alpha\n  3. Beta\n  4. Tail';
  expect(convert(s,'Alpha','Beta','fold')).toBe('- Parent\n  1. Keep <!-- localmd:ol:a -->\n\n  - `lmd:toggle` 折叠标题\n\n    2. Alpha <!-- localmd:ol:a -->\n    3. Beta\n\n  4. Tail <!-- localmd:ol:a -->')
 })
 it('wraps partial mixed root lists, keeping the unrelated boundary items',()=>{
  const s='- Before\n- Alpha\n- Beta\n\n1. Gamma\n2. Delta\n3. Tail'
  expect(convert(s,'pha','Del','fold')).toBe('- Before\n\n+ `lmd:toggle` 折叠标题\n\n  - Alpha\n  - Beta\n\n  1. Gamma\n  2. Delta\n\n3. Tail')
 })
 it('wraps adjacent nested OL/UL groups under the same parent',()=>{
  const s='- Parent\n  - Keep\n  - Alpha\n\n  1. Beta\n  2. Gamma\n  3. Tail'
  expect(convert(s,'Alpha','Gamma','fold')).toBe('- Parent\n  - Keep\n\n  + `lmd:toggle` 折叠标题\n\n    - Alpha\n\n    1. Beta\n    2. Gamma\n\n  3. Tail')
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
 it('only admits the AST-equivalent blank separator INSIDE the changed root',()=>{
  const md='Top\n\n- Parent\n  1. Keep\n  2. A\n  3. B\n  4. Tail\n\nBottom'
  const plan=actions(md,md.indexOf('2. A'),md.indexOf('3. B')+4).find(x=>x.id==='fold')!.plan
  const canonical=plan.expectedText.replace('- Parent\n','- Parent\n\n')
  expect(proveSelectionFoldProjection(plan,canonical,render)).toBe(true)
  expect(proveSelectionFoldProjection(plan,canonical.replace('Top\n\n','Top\n\n\n'),render)).toBe(false)
  expect(proveSelectionFoldProjection(plan,canonical.replace('    2. A','    2. Changed'),render)).toBe(false)
  expect(proveSelectionFoldProjection(plan,canonical.replace('折叠标题\n\n    2.','折叠标题\n    2.'),render)).toBe(false)
 })
 it('only exposes proven block type choices for completed selections',()=>{
  const md='Alpha Beta',model=buildBlockModel(md,3,render);expect(model.ok).toBe(true)
  if(!model.ok)return
  const options=selectionBlockTypes(model.model,{start:0,end:5},render)
  for(const [id,mark] of [['h1','#'],['h2','##'],['heading','###'],['h4','####'],['h5','#####'],['h6','######'],['bullet','-'],['ordered','1.'],['quote','>']])
   expect(options.find(c=>c.id===id)?.plan.expectedText).toBe(mark+' Alpha Beta')
  const nested='- Parent\n  - Child\n- Other',r=buildBlockModel(nested,3,render);if(!r.ok)throw Error('bad fixture')
  expect(selectionBlockTypes(r.model,{start:nested.indexOf('Child'),end:nested.length},render)).toEqual([])
 })
 it('does not split a surrogate pair or infer a stale selection',()=>{
  const s='😀 end';for(const [a,b] of [[1,3],[-1,2],[5,4],[0,127]])expect(actions(s,a,b)).toEqual([])
 })
})

describe('clear formatting shortcuts',()=>{
 const plan=(source:string,start:number,end:number,visible?:string)=>{
  const r=buildBlockModel(source,3,render);if(!r.ok)return
  return selectionClearFormat(r.model,0,{start,end},render,visible)?.plan.expectedText
 }
 it('removes bold, italic, strike, code and a simple link without discarding their visible text',()=>{
  const md='**Bold** _italic_ ~~strike~~ `code` [link](https://example.com)'
  expect(plan(md,0,md.length)).toBe('Bold italic strike code link')
 })
 it('clears only the selected word within an emphasized span and preserves other blocks',()=>{
  const md='**Alpha** **Beta** **Gamma**\n\nTail'
  expect(plan(md,6,10,'Alpha Beta Gamma')).toBe('**Alpha** Beta **Gamma**\n\nTail')
 })
 it('does not remove unselected or protected content',()=>{
  expect(plan('plain text',0,5)).toBeUndefined()
  expect(plan('![pic](file.png)',0,16)).toBeUndefined()
  expect(plan('**Alpha**',0,5,'Different')).toBeUndefined()
 })
})
describe('lazy selection proof contract',()=>{
 const cases=[
  ['Alpha and beta\n\nGamma','Alpha','Alpha'],
  ['Alpha and beta\n\nGamma','Alpha','Gamma'],
  ['# Title\n\nBody','Title','Title'],
  ['- One\n- Two\n  - Child\n- Three','One','Three'],
  ['Text **marked** and tail','marked','marked'],
  ['```ts\nconst x=1\n```','const','x=1']
 ] as const
 it.each(cases)('defers hidden actions without changing any proved plan: %s',(md,from,to)=>{
  const parsed=buildBlockModel(md,7,render);if(!parsed.ok)throw Error(parsed.reason)
  const pick={start:md.indexOf(from),end:md.lastIndexOf(to)+to.length}
  const all=selectionConversions(parsed.model,pick,render),quick=selectionConversions(parsed.model,pick,render,'toolbar'),extra=selectionConversions(parsed.model,pick,render,'typeExtras')
  const byId=(rows:typeof all)=>Object.fromEntries(rows.map(x=>[x.id,x]))
  expect(quick.some(c=>c.id==='heading'||c.id==='fence')).toBe(false)
  expect(extra.every(c=>c.id==='heading'||c.id==='fence')).toBe(true)
  expect(byId([...quick,...extra])).toEqual(byId(all))
  expect(selectionBlockTypes(parsed.model,pick,render,[...quick,...extra])).toEqual(selectionBlockTypes(parsed.model,pick,render,all))
 })
})

describe('list row formatting preserves Markdown structure',()=>{
 const run=(src:string,a:number,b:number,cmd:RowAction,exit=false)=>{
  const m=buildBlockModel(src,5,render);if(!m.ok)return
  const rows=prepareInlineRows(m.model,{start:a,end:b});if(!rows)return
  return (exit?planPlainListExit(m.model,rows,render):planRowFormatting(m.model,rows,cmd,render))?.expectedText
 }
 it.each([['bold','**'],['italic','*'],['strike','~~']] as const)('formats multiple selected labels once: %s',(cmd,mark)=>{
  const src='1. Before\n2. First\n3. Second\n4. After'
  expect(run(src,src.indexOf('First')+1,src.indexOf('Second')+3,cmd)).toBe(
   '1. Before\n2. F'+mark+'irst'+mark+'\n3. '+mark+'Sec'+mark+'ond\n4. After')
 })
 it('removes only the selected format, preserving other formats and parentage',()=>{
  const src='- **One**\n  - **Two**\n- preserve'
  expect(run(src,0,src.indexOf('\n- preserve'),'bold')).toBe('- One\n  - Two\n- preserve')
 })
 it('preserves existing inline marks when marking multiple list labels',()=>{
  const src='- *Hot* tip\n- next'
  expect(run(src,0,src.length,'bold')).toBe('- ***Hot* tip**\n- **next**')
 })
 it('clears an entire formatted OL item, leaving numbers and descendants alone',()=>{
  const src='3. Before\n4. **Item**\n   - Kid\n5. Tail'
  expect(run(src,src.indexOf('4. '),src.indexOf('\n   -'),'clear')).toBe(src.replace('**Item**','Item'))
 })
 it('can exit a single completely selected unformatted root LI without renumbering neighbours',()=>{
  const src='1. A\n2. B\n3. C'
  expect(run(src,src.indexOf('B'),src.indexOf('B')+1,'clear',true)).toBe('1. A\n\nB\n\n3. C')
  expect(run('- Parent\n  - Child\n- Tail',2,8,'clear',true)).toBeUndefined()
  expect(run('- plain',2,4,'clear',true)).toBeUndefined()
 })
 it('retains check states and avoids placing formatting before the mandatory checkbox gap',()=>{
  const src='- [x] first\n- [ ] next'
  expect(run(src,0,src.length,'italic')).toBe('- [x] *first*\n- [ ] *next*')
 })
 it('rejects a selection that silently omits unrelated unsupported contents',()=>{
  const src='- Alpha\n- ![picture](x)\n- Gamma'
  expect(run(src,0,src.length,'italic')).toBeUndefined()
 })
})

// Validate the lightweight menu pass against the authoritative click and
// instrument the actual Lute entry. A long unrelated page must never be
// reparsed just to decide the three mark buttons for two adjacent items.
describe('inline row picker performance contract',()=>{
 it('proves only the selected labels for menu previews and the entire source on execution',()=>{
  const src='PERF_START\n\n'+Array.from({length:160},(_,i)=>'- sample '+i).join('\n')+'\n\nPERF_END'
  const model=buildBlockModel(src,8,render);if(!model.ok)throw Error(model.reason)
  const from=src.indexOf('sample 75'),end=src.indexOf('sample 76')+9
  const rows=prepareInlineRows(model.model,{start:from,end});if(!rows)throw Error('missing labels')
  for(const cmd of ['bold','italic','strike'] as const){
   const parsed:string[]=[],probe=(s:string)=>{parsed.push(s);return render(s)}
   const local=planRowFormatting(model.model,rows,cmd,probe,true)
   expect(local?.expectedText).toBeTruthy()
   expect(parsed.length).toBe(1);expect(parsed[0].length).toBeLessThan(64)
   expect(parsed[0]).not.toContain('PERF_')
   const full=planRowFormatting(model.model,rows,cmd,probe)
   expect(full?.expectedText).toBe(local?.expectedText)
   expect(parsed[1]).toContain('PERF_START');expect(parsed[1]).toContain('PERF_END')
  }
 })
 it.each(['- [x] first\n- [ ] next','- *Hot* tip\n- next','1. **One**\n2. **Two**'])('matches full AST for each offered verified label operation: %s',src=>{
  const m=buildBlockModel(src,4,render);if(!m.ok)throw Error(m.reason)
  const rows=prepareInlineRows(m.model,{start:0,end:src.length});if(!rows)throw Error('bad rows')
  for(const action of ['bold','italic','strike','clear'] as const)
   expect(planRowFormatting(m.model,rows,action,render,true)?.expectedText).toBe(planRowFormatting(m.model,rows,action,render)?.expectedText)
 })
})

describe('selection-local clear proof beyond block conversions',()=>{
 function plan(md:string,word:string,from=0){const a=md.indexOf(word,from);return clearLeafPlan(md,9,a,a+word.length,render)?.plan.expectedText}
 it('clears only the selected, repeated part of nested existing marks in a heading',()=>{
  const md='## ***甲测试乙*** and **测试**'
  expect(plan(md,'测试',md.lastIndexOf('测试'))).toBe('## ***甲测试乙*** and 测试')
  expect(plan('## **甲测试乙**','测试')).toBe('## **甲**测试**乙**')
 })
 it('leaves neighbouring image, link, inline code, tasks, table alignment and every other byte untouched',()=>{
  const md='| L | R |\n| :- | -: |\n| ![z](z) | **beta** |\n\n- [x] [s](u) and `code`\n'
  expect(plan(md,'beta')).toBe(md.replace('**beta**','beta'))
 })
 it('does not flatten literal markup or turn previously protected characters into Markdown',()=>{
  for(const [s,t] of [['```md\n**target**\n```','target'],['a `**x**` b','**x**'],['![beta](u)','beta'],['- `lmd:toggle` title\n  - child','lmd:toggle'],['\\*not a mark\\*','not a mark']])expect(plan(s,t)).toBeUndefined()
 })
 it('removes a link or code wrapper while preserving matching labels elsewhere',()=>{
  const md='> [link](https://example.com) and `link`'
  expect(plan(md,'link')).toBe('> link and `link`')
  expect(plan(md,'link',md.indexOf('`'))).toBe('> [link](https://example.com) and link')
 })
})
