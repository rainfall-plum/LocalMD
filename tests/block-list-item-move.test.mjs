import {it,expect,beforeAll} from 'vitest'
import {createRequire} from 'node:module'
import {buildBlockModel} from '../editor/block-model'
import {planListItemMove} from '../editor/list-item-move'
import {proveBlockMoveProjection} from '../editor/block-gap-proof'
const require=createRequire(import.meta.url)
let render
beforeAll(()=>{require('../node_modules/vditor/dist/js/lute/lute.min.js');const lute=Lute.New();lute.SetHeadingID(true);render=md=>lute.RenderJSON(md)})
const move=(md,path,from,before)=>{const m=buildBlockModel(md,1,render);expect(m.ok,m.reason).toBe(true);return planListItemMove(m.model,0,path,from,before,render)?.expectedText}
it.each([
 ['1. A\n2. B\n3. C',[],2,0,'1. C\n2. A\n3. B'],
 ['1. A\n1. B\n1. C',[],2,0,'1. C\n1. A\n1. B'],
 ['- A\n  - Child\n- B\n- C',[],0,3,'- B\n- C\n- A\n  - Child'],
 ['- A\n  - Child One\n    - Grandchild\n  - Child Two\n- B',[0,0],1,0,'- A\n  - Child Two\n  - Child One\n    - Grandchild\n- B'],
 ['- [x] A\n- [ ] B\n- [x] C',[],1,0,'- [ ] B\n- [x] A\n- [x] C'],
 ['1. Parent\n   1. Alpha <!-- localmd:ol:a -->\n   2. Beta\n   3. Gamma\n2. Tail',[0,0],2,0,'1. Parent\n   1. Gamma <!-- localmd:ol:a -->\n   2. Alpha\n   3. Beta\n2. Tail']
])('reorders exact list items %s',(md,path,from,before,want)=>expect(move(md,path,from,before)).toBe(want))
it('preserves content outside the list, and rejects protected headings and unknown nested marker',()=>{
 const md='- A\n- B\n\nTail';expect(move(md,[],1,0)).toBe('- B\n- A\n\nTail')
 expect(move('- # Heading\n- B',[],1,0)).toBeUndefined()
 expect(move('- A\n- B <!-- localmd:unknown -->',[],1,0)).toBeUndefined()
})
it('proves only benign heading and root whitespace normalization',()=>{
 expect(proveBlockMoveProjection('##     Title ####\n\n\nBody','## Title\n\nBody',1,render)).toBe(true)
 expect(proveBlockMoveProjection('One\n\n## Title','Two\n\n## Title',1,render)).toBe(false)
 expect(proveBlockMoveProjection('## A\n\nB','### A\n\nB',1,render)).toBe(false)
})
import {planBlockTransaction} from '../editor/block-transaction'
function headings(md,from,before){
 const m=buildBlockModel(md,1,render);expect(m.ok,m.reason).toBe(true)
 return planBlockTransaction(m.model,{first:from,last:from},{type:'move',before},render)
}
it('renumbers a clear numbered heading series and preserves the old natural anchor',()=>{
 const p=headings('## 1. Alpha\n\n## 2. Beta\n\n## 3. Gamma\n\n[Go](#2-beta)',2,0)
 expect(p.expectedText).toBe('## 1. Gamma {3-gamma}\n\n## 2. Alpha {1-alpha}\n\n## 3. Beta {2-beta}\n\n[Go](#2-beta)')
})
it('does not rewrite ordinary, date-like or nonconsecutive heading text',()=>{
 for(const md of ['## 2024. Alpha\n\n## 2025. Beta','## Alpha\n\n## Beta','## 1. Alpha\n\n## 3. Beta']){
  expect(headings(md,1,0).expectedText).toBe(md.split('\n\n').reverse().join('\n\n'))
 }
})

it('ordinary link-title moves can preserve their known navigation alias',()=>{
 const p=headings('## [Title](https://example.invalid)\n\n## Y\n\n[Go](#title)',1,0)
 expect(p.expectedText).toBe('## Y\n\n## [Title](https://example.invalid)\n\n[Go](#title)')
})
it('renumbering does not silently redirect duplicate title aliases or literal legacy links',()=>{
 expect(headings('## 1. Same\n\n## 2. Same',1,0)).toEqual({ok:false,reason:'wouldRetargetHeading'})
 expect(headings('## 1. Alpha\n\n## 2. Beta\n\n[Go](#1.%20alpha)',1,0)).toEqual({ok:false,reason:'wouldRetargetHeading'})
})
it('proves numeric marker normalization without mutating authored source or content',()=>{
 expect(proveBlockMoveProjection('1. A\n1. B\n1. C','1. A\n2. B\n3. C',1,render)).toBe(true)
 expect(proveBlockMoveProjection('5. A\n5. B','1. A\n2. B',1,render)).toBe(false)
 expect(proveBlockMoveProjection('1. A\n1. B\n1. C','1. A\n2. Changed\n3. C',1,render)).toBe(false)
 expect(proveBlockMoveProjection('1. A\n   1. child\n1. B','1. A\n1. child\n2. B',1,render)).toBe(false)
})

it('normalizes only the case of an actual checked task marker when proving a block move',()=>{
 const old='Top\n\n- [ ] Parent\n  - [x] Child\n    - Grandchild\n  - [ ] Tail\n- [ ] Next'
 expect(proveBlockMoveProjection(old,old.replace('[x]','[X]'),1,render)).toBe(true)
 expect(proveBlockMoveProjection(old,old.replace('[x]','[ ]'),1,render)).toBe(false)
 expect(proveBlockMoveProjection(old,old.replace('[x] Child','[X] Changed'),1,render)).toBe(false)
 expect(proveBlockMoveProjection('- prose [x] literal','- prose [X] literal',1,render)).toBe(false)
 expect(proveBlockMoveProjection('- [x] text [x]','- [X] text [X]',1,render)).toBe(false)
})
