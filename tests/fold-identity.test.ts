import {describe,it,expect} from 'vitest'
import {linkUnique,linkIdenticalPresentation,type FoldIdentity} from '../editor/fold-identity'
const item=(key:string,title:string,hint:string)=>({key,title,hint})
function identify(before:ReturnType<typeof item>[],after:ReturnType<typeof item>[],surface=false){
  const map=new Map<typeof before[number],typeof before[number]>(),used=new Set<typeof before[number]>()
  linkUnique(before,after,map,used,v=>v.hint?JSON.stringify([v.title,v.hint]):undefined)
  linkUnique(before,after,map,used,v=>v.hint||undefined)
  linkUnique(before,after,map,used,v=>v.title)
  if(surface)linkIdenticalPresentation(before,after,map,used)
  return after.map(r=>map.get(r)?.key)
}
describe('fold view instance matching',()=>{
 it('distinguishes sibling title edits and preserves stable instances after reordering',()=>{
   const before=[item('1','Same','one'),item('2','Same','two')]
   expect(identify(before,[item('x','Same renamed','one'),item('y','Same','two')])).toEqual(['1','2'])
   expect(identify(before,[item('y','Same','two'),item('x','Same','one')])).toEqual(['2','1'])
 })
 it('does not transfer ambiguous state after deletion/insertion',()=>{
   const before=[item('1','Same','body'),item('2','Same','body')]
   expect(identify(before,[item('x','Same','body')])).toEqual([undefined])
   expect(identify(before,[item('x','Same','body'),item('y','Same','body'),item('z','Same','body')],true)).toEqual([undefined,undefined,undefined])
 })
 it('preserves identical occurrences when presentation only changes, and unique titles when the body is edited',()=>{
   const before=[item('1','Same','body'),item('2','Same','body')]
   expect(identify(before,[item('x','Same','body'),item('y','Same','body')],true)).toEqual(['1','2'])
   expect(identify([item('3','Unique','old')],[item('x','Unique','new')])).toEqual(['3'])
 })
 it('does not reuse one old instance twice',()=>{
   const old=[item('1','Old','one')],next=[item('x','Old','one'),item('y','Renamed','one')]
   expect(identify(old,next)).toEqual(['1',undefined])
 })
})