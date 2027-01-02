import {beforeAll,it,expect} from 'vitest'
import {createRequire} from 'node:module'
import {buildBlockModel,blockWitnesses,readBlockNodes} from '../editor/block-model'
import {mapListSource,planListItemMove,planListItemTransfer} from '../editor/list-item-move'

const require=createRequire(import.meta.url)
let render
beforeAll(()=>{
 require('../node_modules/vditor/dist/js/lute/lute.min.js')
 const lute=Lute.New();lute.SetHeadingID(true)
 render=md=>lute.RenderJSON(md)
})
const modelFor=md=>{
 const result=buildBlockModel(md,1,render)
 expect(result.ok,result.reason).toBe(true)
 return result.model
}
function checkMove(md,path,from,before,want,untouchedPrefix='',untouchedSuffix=''){
 const m=modelFor(md),plan=planListItemMove(m,0,path,from,before,render)
 expect(plan?.expectedText).toBe(want)
 expect(plan.baseRevision).toBe(m.revision)
 expect(plan.baseText).toBe(md)
 expect(md.slice(0,plan.start)+plan.replacement+md.slice(plan.end)).toBe(want)
 expect(md.slice(0,plan.start)).toBe(untouchedPrefix)
 expect(md.slice(plan.end)).toBe(untouchedSuffix)
 return {before:blockWitnesses(m),after:readBlockNodes(want,m.revision,render)}
}

it('keeps an authored jump in an unselected ordered sibling, without normalizing its AST or original bytes',()=>{
 const result=checkMove('1. A\n2. B\n9. C',[],0,2,'1. B\n2. A\n9. C','','\n9. C')
 expect(result.after[0].Children[2]).toEqual(result.before[0].Children[2])
})

it.each([
 ['1. A\n2. B\n9. C',[],1,0,'1. B\n2. A\n9. C','','\n9. C'],
 ['8. Keep\n2. A\n3. B\n9. Tail',[],2,1,'8. Keep\n2. B\n3. A\n9. Tail','8. Keep\n','\n9. Tail'],
 ['5. A\n5. B\n9. C',[],1,0,'5. B\n5. A\n9. C','','\n9. C'],
 ['1. A\r\n2. B\r\n9. C',[],0,2,'1. B\r\n2. A\r\n9. C','','\r\n9. C'],
 ['1. A\n2. B\n09. C',[],0,2,'1. B\n2. A\n09. C','','\n09. C'],
 ['1. A\n2. B\n3. C',[],2,0,'1. C\n2. A\n3. B','',''],
 ['1. A\n1. B\n1. C',[],2,0,'1. C\n1. A\n1. B','',''],
])('reorders only the authored marker slots in %s',(md,path,from,before,want,prefix,suffix)=>{
 checkMove(md,path,from,before,want,prefix,suffix)
})

it('preserves nested list scoped style while swapping local consecutive slots',()=>{
 const md='- P\n  1. A <!-- localmd:ol:a -->\n  2. B\n  9. C\n- Tail'
 const want='- P\n  1. B <!-- localmd:ol:a -->\n  2. A\n  9. C\n- Tail'
 checkMove(md,[0,0],1,0,want,'- P\n','\n  9. C\n- Tail')
})

it('does not grant a new marker projection for parenthesized numbers',()=>{
 const md='1) A\n2) B\n9) C',m=modelFor(md),root=blockWitnesses(m)[0]
 // Pinned Lute exposes period-normalized Data even though Delimiter is ')'.
 // The existing exact source mapper cannot certify this spelling.
 expect(root.ListData.Delimiter).toBe(41)
 expect(root.Children.map(item=>item.Data)).toEqual(['1.','2.','9.'])
 expect(mapListSource(root,md,true)).toBeUndefined()
 expect(planListItemMove(m,0,[],0,2,render)).toBeUndefined()
})

it('adjusts only the moved subtree indentation when the consecutive slot crosses a digit width',()=>{
 const md='7. Keep\n9. A\n   - Kid\n10. B\n    - [x] Child\n12. Tail'
 const want='7. Keep\n9. B\n   - [x] Child\n10. A\n    - Kid\n12. Tail'
 const result=checkMove(md,[],1,3,want,'7. Keep\n','\n12. Tail')
 expect(result.after[0].Children[0]).toEqual(result.before[0].Children[0])
 expect(result.after[0].Children[3]).toEqual(result.before[0].Children[3])
})

it.each([
 ['1. A\n2. B\n9. C',2,1],
 ['1. A\n2. B\n9. C',0,3],
 ['7. A\n2. B\n3. C',1,0],
 ['1. A\n1. B\n2. C',2,0],
 ['1. A\n02. B\n3. C',1,3],
 ['1. A\n1. # Protected\n9. C',1,0],
])('refuses ambiguous marker policy or a protected heading within the changed slots in %s',(md,from,before)=>{
 expect(planListItemMove(modelFor(md),0,[],from,before,render)).toBeUndefined()
})

it.each([
 '1. A\n2. B\n\nGap\n\n9. C',
 '1. A\n9. B\n\nGap\n\n1. C',
])('keeps cross-root transfers with custom numbering or width changes refused in %s',md=>{
 const source=modelFor(md)
 expect(planListItemTransfer(source,0,1,2,1,render)).toBeUndefined()
})
