import {describe,expect,it,vi} from 'vitest'
import {readSourceEditContext} from '../editor/edit-context-source'
import {planSourceList} from '../editor/source-list-indent'
import {indentSourceArea} from '../editor/code-indent'
const read=(text:string,token:string,end?:string,outdent=false,direction:'forward'|'backward'|'none'='none',render?:(s:string)=>string)=>{
  const a=text.indexOf(token),b=end===undefined?a:text.indexOf(end)+end.length
  return readSourceEditContext(text,a,b,direction,outdent,render)
}
const apply=(s:string,p:ReturnType<typeof planSourceList>)=>p?s.slice(0,p.from)+p.insert+s.slice(p.to):s
describe('SV source context on the existing indentation path',()=>{
  it('provides two effective selected rows, parent ranges and backward anchor/focus without a second parser call',()=>{
    const source='- Parent\n  - First\n  - Second\n  - Third\n- End\n'
    const render=vi.fn((_s:string)=>{throw Error('compact scan must not parse')})
    const c=read(source,'Second','Third',false,'backward',render)
    expect(c).toMatchObject({mode:'sv',kind:'listChild',startKind:'listChild',endKind:'listChild',reason:'plan',confidence:'exact'})
    expect(c.selection).toEqual({kind:'source',collapsed:false,start:source.indexOf('Second'),end:source.indexOf('Third')+5,anchor:source.indexOf('Third')+5,focus:source.indexOf('Second'),direction:'backward'})
    expect(c.items?.witness).toBe('compact')
    expect(c.items?.first.parentRanges).toEqual([{start:0,end:8}])
    expect(c.items?.last.parentRanges).toEqual([{start:0,end:8}])
    expect(source.slice(c.items!.first.range.start,c.items!.first.range.end)).toBe('  - Second')
    expect(source.slice(c.items!.last.range.start,c.items!.last.range.end)).toBe('  - Third')
    expect(apply(source,c.plan)).toBe('- Parent\n  - First\n    - Second\n    - Third\n- End\n')
    expect(render).not.toHaveBeenCalled()
  })
  it('records caller-owned edit guards and never grants mutation from source evidence',()=>{
    const source='- A\n- B',at=source.indexOf('B')
    expect(readSourceEditContext(source,at,at,'none',false)).toMatchObject({owner:'outside',capability:'unknown',guards:{},protectedSelection:'unknown'})
    const meta={owner:'editor' as const,guards:{composing:true},editable:true,docId:'fixture',sourceRevision:7,epoch:2}
    const c=readSourceEditContext(source,at,at,'backward',false,undefined,meta)
    expect(c).toMatchObject({owner:'editor',capability:'composing',guards:{composing:true},docId:'fixture',sourceRevision:7,epoch:2,protectedSelection:'unknown',selection:{kind:'source',direction:'none',collapsed:true},reason:'plan'})
    expect(c.plan).toBeDefined()
  })
  it('keeps first-item Tab, root Shift+Tab structural no-ops, but not ordinary fallback',()=>{
    const source='1. First\n2. Second'
    for(const outdent of [false,true]){
      const c=read(source,'First',undefined,outdent)
      expect(c).toMatchObject({kind:'listMain',confidence:'exact',reason:'structuralBoundary',plan:null})
    }
    expect(read('plain only','plain')).toMatchObject({kind:'unknown',confidence:'unsupported',reason:'notList',plan:undefined})
  })
  it('uses UTF-16 source offsets in checked task text and excludes CRLF from ranges',()=>{
    const source='- Parent\r\n  - [x] A😀中\r\n\r\nAfter\r\n'
    const c=read(source,'中',undefined,true)
    expect(c).toMatchObject({kind:'task',confidence:'exact',reason:'plan'})
    const e=c.items!.first
    expect(e.taskMarker).toBe('checked')
    expect(e.parentRanges).toEqual([{start:0,end:8}])
    expect(e.textRange).toEqual({start:source.indexOf('A😀'),end:source.indexOf('中')+1})
    expect(source.slice(e.markerRange.start,e.markerRange.end)).toBe('-')
    expect(source.slice(e.textRange.start,e.textRange.end)).toBe('A😀中')
    expect(c.selection.anchor-e.textRange.start).toBe(3) // JS/textarea UTF-16: A + surrogate pair
    expect(apply(source,c.plan)).toBe('- Parent\r\n- [x] A😀中\r\n\r\nAfter\r\n')
  })
  it('does not mistake a selection ending at next-line column zero for another selected row',()=>{
    const source='- Parent\n- A\n- B\n- End'
    const c=readSourceEditContext(source,source.indexOf('A'),source.indexOf('- End'),'backward',false)
    expect(source.slice(c.items!.last.range.start,c.items!.last.range.end)).toBe('- B')
    expect(c.items!.effectiveEnd).toBe(source.indexOf('- End')-1)
    expect(c.endKind).toBe('unknown')
    expect(c.confidence).toBe('ambiguous')
    expect(c.selection.anchor).toBe(source.indexOf('- End'))
    expect(apply(source,c.plan)).toBe('- Parent\n  - A\n  - B\n- End')
  })
  it('retains a structural plan without guessing an inline or marker caret kind',()=>{
    const source='- Parent\n- '+String.fromCharCode(96)+'literal'+String.fromCharCode(96)+'\n'
    const c=read(source,'literal')
    expect(c).toMatchObject({kind:'unknown',confidence:'ambiguous',reason:'plan'})
    expect(c.items!.first.plainText).toBe(false)
    expect(c.plan).toBeDefined()
    const marker=readSourceEditContext('- Parent\n- Text',9,9,'none',false)
    expect(marker).toMatchObject({kind:'unknown',confidence:'ambiguous',reason:'plan'})
    const mixed=readSourceEditContext('- Parent\n- Text',9,13,'forward',false)
    expect(mixed).toMatchObject({kind:'unknown',startKind:'unknown',endKind:'listMain',confidence:'ambiguous',reason:'plan'})
  })
  it.each([
    ['| A | B |\n| - | - |\n| C | D |','B','notList'],
    ['- A\n- > literal','literal','unsupported'],
    ['- A\n- B\ncontinuation','B','looseOrAmbiguous'],
    ['paragraph\n- A\n- B','B','looseOrAmbiguous'],
    ['- A\n- B\n\n  continuation','B','looseOrAmbiguous'],
    ['- A\n  - B\n    - C','A','structuralBoundary'],
    ['  - A\n  - B','B','looseOrAmbiguous'],
  ])('reports scanner reason for %s without inventing general AST context',(source,token,reason)=>{
    const c=read(source,token)
    expect(c.reason).toBe(reason)
    if(reason!=='structuralBoundary'){expect(c.kind).toBe('unknown');expect(c.items).toBeUndefined();expect(c.plan).toBeUndefined()}
  })
  it('preserves exact 60k versus confirmed over-budget 70k no-op and avoids Lute',()=>{
    const small=Array.from({length:600},(_,i)=>'- Item'+i+' '+ 'x'.repeat(91)).join('\n')
    const large=Array.from({length:700},(_,i)=>'- Item'+i+' '+ 'x'.repeat(91)).join('\n')
    expect(small.length).toBeGreaterThan(59000);expect(small.length).toBeLessThan(65536)
    expect(large.length).toBeGreaterThan(65536)
    const render=vi.fn((_s:string)=>{throw Error('must not parse')})
    expect(read(small,'Item300',undefined,false,'none',render)).toMatchObject({reason:'plan',kind:'listMain',confidence:'exact'})
    expect(read(large,'Item300',undefined,false,'none',render)).toMatchObject({reason:'overBudget',plan:null,confidence:'overBudget',kind:'unknown'})
    expect(render).not.toHaveBeenCalled()
  })
  it('preserves legacy single oversized final row no-op but does not claim bounded evidence',()=>{
    const source='- Label'+'x'.repeat(70000)
    expect(read(source,'Label')).toMatchObject({reason:'overBudget',plan:null,kind:'unknown',confidence:'overBudget'})
  })
  it('calls the same original witness at most once and reports inability to prove meaning',()=>{
    const source='~~~md\n\n- A\n- B\n\n~~~\n'
    const render=vi.fn((_s:string)=>JSON.stringify({Type:'NodeCodeBlock'}))
    expect(read(source,'B',undefined,false,'none',render)).toMatchObject({reason:'looseOrAmbiguous',kind:'unknown',plan:undefined})
    expect(render).toHaveBeenCalledTimes(1)
    expect(read(source,'B')).toMatchObject({reason:'unsupported',kind:'unknown'})
    const after='~~~md\nExample\n~~~\n\n- A\n- B'
    const confirmed=vi.fn((_s:string)=>JSON.stringify({Type:'NodeListItem',Children:[{Type:'NodeParagraph',Children:[{Type:'NodeText',Data:'LMDListWitnessXB'}]}]}))
    const x=read(after,'B',undefined,false,'none',confirmed)
    expect(x.items?.witness).toBe('lute')
    expect(x.reason).toBe('plan');expect(confirmed).toHaveBeenCalledTimes(1)
    const oversized='~~~md\n'+'z'.repeat(131072)+'\n~~~\n\n- A\n- B'
    confirmed.mockClear()
    expect(read(oversized,'B',undefined,false,'none',confirmed)).toMatchObject({reason:'overBudgetUnverified',kind:'unknown',plan:null})
    expect(confirmed).not.toHaveBeenCalled()
  })
  it('executes the previous plan exactly once, preserving native fallback and backward direction',()=>{
    const area=(value:string,start:number,end=start,selectionDirection:'forward'|'backward'|'none'='none')=>({
      value,selectionStart:start,selectionEnd:end,selectionDirection,
      setRangeText:vi.fn(function(this:any,insert:string,from:number,to:number){this.value=this.value.slice(0,from)+insert+this.value.slice(to)}),
      setSelectionRange:vi.fn()
    })
    const source='- Parent\n- A\n- B'
    const start=source.indexOf('\n- A')+3,end=source.length
    const text=area(source,start,end,'backward')
    const plan=planSourceList(source,start,end,false)!
    expect(indentSourceArea(text as any,false)).toBe(true)
    expect(text.setRangeText).toHaveBeenCalledExactlyOnceWith(plan.insert,plan.from,plan.to,'preserve')
    expect(text.setSelectionRange).toHaveBeenCalledExactlyOnceWith(plan.start,plan.end,'backward')
    expect(text.value).toBe(apply(source,plan))
    const first=area(source,2)
    expect(indentSourceArea(first as any,false)).toBe(false)
    expect(first.setRangeText).not.toHaveBeenCalled()
    const quoted=area('> - Q',5)
    expect(indentSourceArea(quoted as any,false)).toBe(false)
    expect(quoted.setRangeText).not.toHaveBeenCalled()
    const native=area('> Q',3)
    expect(indentSourceArea(native as any,false)).toBe(true)
    expect(native.value).toBe('> Q\t')
  })
})
