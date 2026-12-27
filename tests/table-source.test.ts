import {expect,it,vi} from 'vitest'
import {rememberTables,restoreTableStyles,snapshotTableHistory,restoreTableHistory} from '../editor/table-source'
const table1='|X|Y|\n|---|---|\n|1|2|', table2='| X | Y |\n| ---- | ---- |\n| 1 | 2 |', normal='| X | Y |\n| - | - |\n| 1 | 2 |'
const wrap=(t:string)=>'Repeated left.\n\n'+t+'\n\nRepeated right.'
const join=(a:string,b:string)=>wrap(a)+'\n\n'+wrap(b)+'\n'
const node=()=>({} as Element)
it('uses surviving DOM identity for identical-looking tables with indistinguishable neighbors',()=>{
  const a=node(),b=node(),layout=rememberTables(join(table1,table2),join(normal,normal),[a,b],false)
  const text=wrap(normal)+'\n'
  expect(restoreTableStyles(text,layout,[b])).toEqual({text:wrap(table2)+'\n',ambiguous:false})
  expect(restoreTableStyles(text,layout,[a])).toEqual({text:wrap(table1)+'\n',ambiguous:false})
  expect(restoreTableStyles(join(normal,normal),layout,[b,a]).text).toBe(join(table2,table1))
})
it('does not guess when Vditor rebuilt duplicate nodes and neither neighboring block distinguishes the survivor',()=>{
  const layout=rememberTables(join(table1,table2),join(normal,normal),[node(),node()],false)
  expect(restoreTableStyles(wrap(normal)+'\n',layout,[node()])).toEqual({text:wrap(normal)+'\n',ambiguous:true})
})
it('recognizes rebuilt tables after reordering when independently identified by adjacent text',()=>{
  const mk=(a:string,b:string)=>'A\n\n'+a+'\n\nB\n\nC\n\n'+b+'\n\nD\n'
  const layout=rememberTables(mk(table1,table2),mk(normal,normal),[node(),node()],false)
  const reordered='C\n\n'+normal+'\n\nD\n\nA\n\n'+normal+'\n\nB\n'
  expect(restoreTableStyles(reordered,layout,[node(),node()])).toEqual({text:'C\n\n'+table2+'\n\nD\n\nA\n\n'+table1+'\n\nB\n',ambiguous:false})
})
it('never rewrites identical literal lines in fences of varying type, nesting and length',()=>{
  for(const [f,middle] of [['~~~',''],['````','```\n'],['`````','````\n']]){
    const literal=f+'txt\n'+middle+normal+'\n'+f
    const original=wrap(table1)+'\n\n'+literal+'\n',aligned=wrap(normal)+'\n\n'+literal+'\n'
    const n=node(),layout=rememberTables(original,aligned,[n],false)
    expect(layout.records).toHaveLength(1)
    expect(restoreTableStyles(literal+'\n\n'+wrap(normal),layout,[n]).text).toBe(literal+'\n\n'+wrap(table1))
  }
})

it('keeps a known IR table edit from adding a blank before that table, never guesses after replacement',()=>{
  const tracked=node(),source=wrap(table1),rendered=wrap(normal).replace('left.\n\n','left.\n\n\n')
  const layout=rememberTables(source,rendered,[tracked],true)
  const edited=rendered.replace('| 1 |','| 6 |')
  expect(restoreTableStyles(edited,layout,[tracked]).text).toBe(edited.replace('left.\n\n\n','left.\n\n'))
  expect(restoreTableStyles(edited,layout,[node()]).text).toBe(edited)
  const moved=edited.replace('Repeated right.','Other neighbor')
  expect(restoreTableStyles(moved,layout,[tracked]).text).toBe(moved)
})

it('only the originating undo clone reinstates an edited IR table gap',()=>{
  const make=()=>{const attrs=new Map<string,string>();return {setAttribute:(k:string,v:string)=>attrs.set(k,v),getAttribute:(k:string)=>attrs.get(k)??null,removeAttribute:(k:string)=>attrs.delete(k)} as unknown as HTMLElement}
  const pane=(...ns:HTMLElement[])=>({querySelectorAll:()=>ns}) as unknown as HTMLElement
  const source=wrap(table1),rendered=wrap(normal).replace('left.\n\n','left.\n\n\n')
  const live=make(),trackedUndo=make(),edited=rendered.replace('| 1 |','| 6 |')
  const layout=rememberTables(source,rendered,[live],true),raw=()=>restoreTableStyles(edited,layout,[trackedUndo]).text
  snapshotTableHistory(layout,pane(live),pane(trackedUndo));expect(raw()).toBe(edited)
  const token=trackedUndo.getAttribute('data-lmd-history-table');expect(token).toBeTruthy()
  restoreTableHistory(layout,pane(trackedUndo));expect(trackedUndo.getAttribute('data-lmd-history-table')).toBe(null)
  expect(raw()).toBe(edited.replace('left.\n\n\n','left.\n\n'))
  const stranger=make();stranger.setAttribute('data-lmd-history-table',token!)
  const fresh=rememberTables(source,rendered,[make()],true);restoreTableHistory(fresh,pane(stranger))
  expect(restoreTableStyles(edited,fresh,[stranger]).text).toBe(edited)
})

const nestedNode=(depth=2)=>{
  let li:object|null=null
  for(let d=0;d<depth;d++){
    const parent=li
    li={parentElement:{closest:(type:string)=>type==='li'?parent:null}}
  }
  return {closest:(type:string)=>type==='li'?li:null} as unknown as Element
}
const indented=(s:string,n:number)=>s.split('\n').map(line=>' '.repeat(n)+line).join('\n')
it('reindents a surviving LI table without losing its original source spelling',()=>{
  const n=nestedNode(),lead='- Parent\n- Moved\n\n',deep='- Parent\n  - Moved\n\n'
  const escaped='|X|Y|\n|:--|--:|\n|a\\|b|\x60code\\|value\x60|'
  const canonical='| X    |          Y |\n| :--- | ----------: |\n| a\\|b | \x60code\\|value\x60 |'
  const layout=rememberTables(lead+indented(escaped,2),lead+indented(canonical,2),[n],false)
  expect(layout.records).toHaveLength(1)
  expect(restoreTableStyles(deep+indented(canonical,4),layout,[n])).toEqual({text:deep+indented(escaped,4),ambiguous:false})
  expect(restoreTableStyles(lead+indented(canonical,2),layout,[n])).toEqual({text:lead+indented(escaped,2),ambiguous:false})
  const loaded=rememberTables(deep+indented(escaped,4),deep+indented(canonical,4),[n],false)
  expect(loaded.records).toHaveLength(1)
  expect(restoreTableStyles(deep+indented(canonical,4),loaded,[n]).text).toBe(deep+indented(escaped,4))
})
it('requires actual LI table correspondence for a deep candidate, otherwise protects',()=>{
  const n=nestedNode(),src='- Parent\n- Moved\n\n'+indented(table1,2),aligned='- Parent\n- Moved\n\n'+indented(normal,2)
  const moved='- Parent\n  - Moved\n\n'+indented(normal,4),layout=rememberTables(src,aligned,[n],false)
  expect(restoreTableStyles(moved,layout,[node()])).toEqual({text:moved,ambiguous:true})
  expect(restoreTableStyles(moved,layout,[nestedNode(1)])).toEqual({text:moved,ambiguous:true})
})
it('keeps indented literal tables and fenced list-like examples separate from proven nested tables',()=>{
  const n=nestedNode(),fence='\x60\x60\x60txt\n<pre>\n<!-- code literal\n- Fake\n  - NestedFake\n\n'+indented(normal,4)+'\n\x60\x60\x60'
  const fake=indented(normal,9),top=indented(normal,4)
  const wrapDeep=(t:string)=>top+'\n\n'+fence+'\n\n1. Outer\n   - Inner\n\n'+fake+'\n\n'+indented(t,5)+'\n\nAfter.'
  const src=wrapDeep(table1),rendered=wrapDeep(normal),layout=rememberTables(src,rendered,[n],false)
  expect(layout.records).toHaveLength(1)
  expect(restoreTableStyles(rendered,layout,[n]).text).toBe(src)
  const fakeOnly=top+'\n\n'+fence+'\n\n- Real parent\n\n'+indented('- Fake child\n\n'+normal,6)
  expect(rememberTables(fakeOnly,fakeOnly,[n],false).records).toHaveLength(0)
})

it('only the proved relocated table receives undo provenance, even with duplicate content',()=>{
  const make=(depth:number)=>{
    const attrs=new Map<string,string>()
    return Object.assign(nestedNode(depth),{setAttribute:(k:string,v:string)=>attrs.set(k,v),getAttribute:(k:string)=>attrs.get(k)??null,removeAttribute:(k:string)=>attrs.delete(k)}) as unknown as HTMLElement
  }
  const list=(a:string,b:string)=>'- Lead\n- Moved\n\n'+indented(a,2)+'\n\nIndependent block.\n\n- Other root\n\n'+indented(b,2)
  const moved=(a:string,b:string)=>'- Lead\n  - Moved\n\n'+indented(a,4)+'\n\nIndependent block.\n\n- Other root\n\n'+indented(b,2)
  const live=make(2),other=make(1),layout=rememberTables(list(table1,table2),list(normal,normal),[live,other],false)
  expect(layout.records).toHaveLength(2)
  expect(layout.history.size).toBe(0)
  expect(restoreTableStyles(moved(normal,normal),layout,[live,other])).toEqual({text:moved(table1,table2),ambiguous:false})
  expect(layout.history.size).toBe(1)
  const clone=make(2),cloneOther=make(1),pane=(...ns:HTMLElement[])=>({querySelectorAll:()=>ns}) as unknown as HTMLElement
  snapshotTableHistory(layout,pane(live,other),pane(clone,cloneOther))
  expect(clone.getAttribute('data-lmd-history-table')).toBeTruthy()
  expect(cloneOther.getAttribute('data-lmd-history-table')).toBe(null)
  restoreTableHistory(layout,pane(clone))
  expect(clone.getAttribute('data-lmd-history-table')).toBe(null)
  expect(restoreTableStyles(moved(normal,normal),layout,[clone,cloneOther])).toEqual({text:moved(table1,table2),ambiguous:false})
  const changed=normal.replace('| 1 |','| new |')
  expect(restoreTableStyles(moved(changed,normal),layout,[clone,cloneOther])).toEqual({text:moved(changed,table2),ambiguous:false})
})

it('fails closed when raw HTML or an unmatched comment could mimic a deep list table',()=>{
  const n=nestedNode()
  const shallow='- Parent\n- Moved\n\n',layout=rememberTables(shallow+indented(table1,2),shallow+indented(normal,2),[n],false)
  const fake='- Parent\n  - Moved\n\n'+indented(normal,4)
  // A true table in a different unsupported (quoted) source container may
  // accidentally balance the candidate count. It must not give a literal
  // table inside HTML the other table's original source spelling.
  const actual='\n\n> - Real\n>   - Nested\n>\n>     '+normal.split('\n').join('\n>     ')
  for(const raw of ['<pre>\n'+fake+'\n</pre>','- <textarea>\n'+fake+'\n</textarea>','intro <!--\n'+fake+'\n-->']){
    const serialized=raw+actual
    expect(restoreTableStyles(serialized,layout,[n])).toEqual({text:serialized,ambiguous:true})
    expect(rememberTables(serialized,serialized,[n],false).records).toHaveLength(0)
  }
  const html='<pre>\n'+fake+'\n</pre>\n\n'
  const shallowLayout=rememberTables(html+table1,html+normal,[node()],false)
  expect(restoreTableStyles(html+normal,shallowLayout,[node()])).toEqual({text:html+table1,ambiguous:false})
  const toc='<!-- localmd:toc:start -->\n\n<!-- localmd:toc:end -->\n\n'
  expect(restoreTableStyles(toc+fake,layout,[n])).toEqual({text:toc+'- Parent\n  - Moved\n\n'+indented(table1,4),ambiguous:false})
})

it('checks a repeated unclosed comment with just two forward searches',()=>{
  const n=nestedNode(),shallow='- Parent\n- Moved\n\n'
  const layout=rememberTables(shallow+indented(table1,2),shallow+indented(normal,2),[n],false)
  const line='<!--'.repeat(50_000),serialized=line+'\n- Parent\n  - Moved\n\n'+indented(normal,4)
  const original=String.prototype.indexOf
  let searches=0
  // Verify the bound deterministically, rather than using a timing
  // threshold that could fail on a busy machine.
  const spy=vi.spyOn(String.prototype,'indexOf').mockImplementation(function(this:string,needle:string,from?:number){
    if(String(this)===line&&(needle==='<!--'||needle==='-->'))searches++
    return original.call(this,needle,from)
  })
  let result
  try{result=restoreTableStyles(serialized,layout,[n])}finally{spy.mockRestore()}
  expect(searches).toBe(2)
  expect(result).toEqual({text:serialized,ambiguous:true})
})
