import {expect,it} from 'vitest'
import {planSourceList} from '../editor/source-list-indent'
const input=(text:string,token:string,outdent=false,end?:string)=>{
 const start=text.indexOf(token)+1
 const p=planSourceList(text,start,end?text.indexOf(end)+end.length:start,outdent)
 return p?{text:text.slice(0,p.from)+p.insert+text.slice(p.to),pos:p.start}:p
}
it('nests a numbered header below its previous sibling without touching later source or selection',()=>{
 const t='100. 父\n101. 子项\n     - 孙\n102. 尾'
 const x=input(t,'子项')
 expect(x?.text).toBe('100. 父\n     1. 子项\n        - 孙\n101. 尾')
 expect(x?.text[x!.pos]).toBe('项')
})
it('promotes across list types and keeps checked state, descendants and adopted siblings',()=>{
 const t='9. 父\n   - 大\n     - 子\n   - 乙\n     - 后\n10. 尾'
 expect(input(t,'大',true)?.text).toBe('9. 父\n10. 大\n    - 子\n    - 乙\n      - 后\n11. 尾')
 expect(input('- 父\n  1. [x] 子\n  2. 同','子',true)?.text).toBe('- 父\n- [x] 子\n  2. 同')
})
it('moves a selected group with descendants and does not fabricate a parent for first items',()=>{
 expect(input('- 父\n- 左\n- 右\n  - [x] 子\n- 尾','左',false,'右')?.text).toBe('- 父\n  - 左\n  - 右\n    - [x] 子\n- 尾')
 expect(input('1. 孤立','孤立')).toBeNull()
 expect(input('- 顶层','顶层',true)).toBeNull()
})
it('keeps native editing for ambiguous/loose/source-only contexts and preformatted literals',()=>{
 for(const t of ['```\n\n- 父\n- 子\n\n```','<!--\n\n- 父\n- 子\n\n-->','- 父\n- 子\n\n  原样续行','> - 父\n> - 子','    - 父\n    - 子','    - 父\n- 子','- 父\n- 子\n续行'])
  expect(input(t,'子')).toBeUndefined()
})

it('handles checked and blank fresh items as well as inline formatting',()=>{
 const source='- **父**\n- '
 const p=planSourceList(source,source.length,source.length,false)!
 expect(source.slice(0,p.from)+p.insert).toBe('- **父**\n  - ')
 expect(input('- [ ] 父\n- [x] 子','子')?.text).toBe('- [ ] 父\n  - [x] 子')
})

it('retains deliberate numbering conventions while updating sequential siblings',()=>{
 expect(input('1. 前\n2. 子\n3. 后','子')?.text).toBe('1. 前\n   1. 子\n2. 后')
 expect(input('1. 前\n1. 子\n1. 后','子')?.text).toBe('1. 前\n   1. 子\n1. 后')
 expect(input('1. 前\n2. 子\n99. 后','子')?.text).toBe('1. 前\n   1. 子\n99. 后')
})
