import { describe, expect, it } from 'vitest'
import { planCodeIndent } from '../editor/code-indent.js'

const apply=(s:string,a:number,b:number,out=false)=>{
  const change=planCodeIndent(s,a,b,out)
  return change?{text:s.slice(0,change.from)+change.insert+s.slice(change.to),start:change.start,end:change.end}:{text:s,start:a,end:b}
}
describe('local code and source indentation',()=>{
  it('inserts a literal tab at a caret (never a missing options string)',()=>{
    expect(apply('ONE',1,1)).toEqual({text:'O\tNE',start:2,end:2})
    expect(apply('',0,0)).toEqual({text:'\t',start:1,end:1})
  })
  it('indents every selected line, ignoring an unselected trailing line at column zero',()=>{
    expect(apply('A\nB\nC',0,4)).toEqual({text:'\tA\n\tB\nC',start:1,end:6})
    expect(apply('A\n\nB\n',0,5)).toEqual({text:'\tA\n\t\n\tB\n',start:1,end:8})
  })
  it('outdents tabs, one to four spaces, and never touches literal inner whitespace',()=>{
    expect(apply('P\n\tA  x\n  B\n     C\nQ',2,18,true)).toEqual({text:'P\nA  x\nB\n C\nQ',start:2,end:11})
    expect(apply('ABC',1,1,true)).toEqual({text:'ABC',start:1,end:1})
  })
  it('maps offsets inside removed indentation without crossing line boundaries',()=>{
    expect(apply('    A\n  B',2,7,true)).toEqual({text:'A\nB',start:0,end:2})
  })
  it('leaves Unicode and unselected file regions byte-for-byte alone',()=>{
    const after='\n\n'+'界😀Φ'.repeat(5000), before='→标题\n'
    expect(apply(before+'  abc'+after,before.length+3,before.length+3,true)).toEqual({
      text:before+'abc'+after,start:before.length+1,end:before.length+1})
  })
})
