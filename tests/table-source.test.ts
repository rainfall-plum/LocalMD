import {expect,it} from 'vitest'
import {rememberTables,restoreTableStyles} from '../editor/table-source'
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
