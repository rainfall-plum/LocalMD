import {describe,it,expect} from 'vitest'
import {placeTaskStrip,type TaskStripRect} from '../editor/task-strip-placement'
const rect=(left:number,top:number,right:number,bottom:number):TaskStripRect=>({left,top,right,bottom})
const oldCheckbox=rect(82.203125,219.125,95.203125,232.125)
const oldAnchor={left:82.203125,right:1035,top:214.125,bottom:235.125,lineCenter:224.625}
const hit=(x:TaskStripRect,y:TaskStripRect)=>x.left<y.right&&x.right>y.left&&x.top<y.bottom&&x.bottom>y.top
const check=(view:TaskStripRect,a:TaskStripRect&{lineCenter:number},w:number,h:number,obs:TaskStripRect[])=>{
 const p=placeTaskStrip(view,a,{width:w,height:h},obs)
 if(!p)return p
 const r=rect(p.x,p.y,p.x+w,p.y+h)
 expect(r.left).toBeGreaterThanOrEqual(view.left);expect(r.right).toBeLessThanOrEqual(view.right)
 expect(r.top).toBeGreaterThanOrEqual(view.top);expect(r.bottom).toBeLessThanOrEqual(view.bottom)
 expect(p.room).toBe(h)
 for(const x of obs)expect(hit(r,rect(x.left-6,x.top-6,x.right+6,x.bottom+6))).toBe(false)
 if(p.side==='beside')expect(r.left>=a.right+6||r.right<=a.left-6).toBe(true)
 if(p.side==='above')expect(r.bottom).toBeLessThanOrEqual(a.top-6)
 if(p.side==='below')expect(r.top).toBeGreaterThanOrEqual(a.bottom+6)
 return p
}
describe('native task checkbox action strip',()=>{
 it('repositions the original hanging checkbox overlap instead of clipping left',()=>{
  const p=check(rect(6,43,1064,733),oldAnchor,71,39,[oldCheckbox])
  expect(p).toEqual({side:'above',x:993,y:169.125,room:39})
 })
 it('keeps familiar right and left lanes when genuinely clear',()=>{
  const view=rect(6,43,1064,733),a={left:180,right:500,top:100,bottom:126,lineCenter:113},cb=rect(180,105,193,118)
  expect(check(view,a,71,39,[cb])).toEqual({side:'beside',x:506,y:93.5,room:39})
  expect(check(view,{...a,right:1060},71,39,[cb])).toEqual({side:'beside',x:103,y:93.5,room:39})
 })
 it('moves away from neighbor checkbox and uses an unobstructed vertical lane',()=>{
  const view=rect(6,43,155,145),a={left:40,right:148,top:84,bottom:106,lineCenter:95}
  const cb=rect(40,89,53,102),above=rect(90,50,103,63)
  const p=check(view,a,71,30,[cb,above])
  expect(p).toEqual({side:'below',x:84,y:112,room:30})
 })
 it('hides only when no complete safe lane fits; restores with more pane height',()=>{
  const a={left:20,right:95,top:30,bottom:56,lineCenter:43},cb=rect(20,33,33,46)
  expect(check(rect(6,9,100,74),a,71,39,[cb])).toBeUndefined()
  expect(check(rect(6,9,100,120),a,71,39,[cb])).toBeDefined()
  expect(placeTaskStrip(rect(6,9,60,120),a,{width:71,height:39},[cb])).toBeUndefined()
  expect(placeTaskStrip(rect(6,9,100,120),a,{width:71,height:39},[])).toBeUndefined()
 })
 it('respects narrow pane/rail and pathological coordinates across a finite geometry matrix',()=>{
  let accepted=0,rejected=0
  for(const w of [60,84,120,240,390,1024])for(const h of [40,70,120,280,800])
   for(const indent of [0,8,32,80,185,340])for(const line of [8,32,65,160]){
    const view=rect(6,6,w-6,h-6),a={left:indent,right:Math.max(indent+20,w-8),top:line,bottom:line+21,lineCenter:line+10.5}
    const cb=rect(indent,line+4,indent+13,line+17),peer=rect(Math.max(0,indent-26),line-18,Math.max(0,indent-26)+13,line-5)
    if(check(view,a,71,39,[cb,peer]))accepted++;else rejected++
   }
  expect(accepted).toBeGreaterThan(100);expect(rejected).toBeGreaterThan(100)
 })
})
