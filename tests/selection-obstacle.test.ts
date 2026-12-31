import {describe,it,expect} from 'vitest'
import {placeSelectionPair,placeTypeMenu} from '../editor/selection-obstacle'

const R=(left:number,top:number,right:number,bottom:number)=>({left,top,right,bottom})
const s={w:185,h:112},p={x:359,y:100},v=R(6,47,544,424),text=R(398,63,436,86)
const hit=(a:ReturnType<typeof R>,b:ReturnType<typeof R>)=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom
describe('joint selection and native popup layout',()=>{
 it('preserves both independent anchor positions if genuinely separate',()=>{
  const n=R(473,123,544,162),a={x:105,y:100},r=placeSelectionPair(a,s,v,text,n)
  expect(r).toEqual({kind:'natural',palette:a,native:{x:473,y:123}})
 })
 it('clears the observed compact list strip in the same visual row, without forcing the heights to match',()=>{
  const r=placeSelectionPair(p,s,v,text,R(473,123,544,162))
  expect(r.kind).toBe('row');expect(r.palette.y).toBe(r.native.y)
  expect(r.native.x-r.palette.x-s.w).toBe(8)
 })
 it('also separates touching popups but leaves an existing 8 px gap alone',()=>{
  const n=R(300,120,371,159)
  expect(placeSelectionPair({x:114,y:125},s,v,text,n).kind).toBe('row')
  expect(placeSelectionPair({x:107,y:125},s,v,text,n).kind).toBe('natural')
 })
 it('chooses the opposite side at either viewport edge',()=>{
  const view=R(6,6,600,430),sel=R(250,20,310,46)
  for(const [x,side] of [[6,'right'],[515,'left']] as const){
   const r=placeSelectionPair({x:x===6?10:380,y:120},s,view,sel,R(x,107,x+72,146))
   expect(r.kind).toBe('row');expect(r.palette.x>r.native.x).toBe(side==='right')
  }
 })
 it('uses a vertical stack in a too-narrow pane, without hiding the controls',()=>{
  const r=placeSelectionPair({x:12,y:124},s,R(6,32,204,432),R(25,82,90,110),R(66,126,140,162))
  expect(r.kind).toBe('stack');expect(Math.max(r.native.y-r.palette.y-s.h,r.palette.y-r.native.y-36)).toBe(8)
 })
 it('uses the whole table property form and protects existing nearby click targets',()=>{
  const n=R(270,124,516,290),view=R(6,40,540,460),guard=R(10,175,50,207),sel=R(45,90,148,116)
  const r=placeSelectionPair({x:210,y:132},s,view,sel,n,[guard]);expect(r.kind).not.toBe('defer')
  const a=R(r.palette.x,r.palette.y,r.palette.x+s.w,r.palette.y+s.h),b=R(r.native.x,r.native.y,r.native.x+246,r.native.y+166)
  expect(hit(a,b)||hit(a,sel)||hit(b,sel)||hit(a,guard)||hit(b,guard)).toBe(false)
 })
 it('uses opposite sides of a full-width selection rather than deferring a panel',()=>{
  const r=placeSelectionPair({x:6,y:145},{w:140,h:58},R(6,6,166,210),R(6,68,166,142),R(64,148,160,196))
  expect(r.kind).toBe('offset');expect(r.palette.y+58<=68&&r.native.y>=142||r.native.y+48<=68&&r.palette.y>=142).toBe(true)
 })
 it('temporarily defers only when there is no safe simultaneous fit',()=>{
  expect(placeSelectionPair({x:6,y:120},s,R(6,50,191,232),R(6,50,191,119),R(20,130,60,200)).kind).toBe('defer')
 })
 it('preserves the available side lane for a multiline selection',()=>{
  const r=placeSelectionPair({x:1030,y:50},s,R(6,6,1224,650),R(75,62,425,178),R(1145,68,1224,112),[],'right')
  expect(r.kind).toBe('row');expect(r.palette.x).toBeGreaterThan(425);expect(r.palette.y).toBe(r.native.y)
 })
 it('type menu flips to the side with room for all of its rows, clear of the native form',()=>{
  const r=placeTypeMenu(R(250,140,435,252),R(255,145,425,174),202,300,R(6,6,750,420),R(60,40,105,64),R(450,80,700,360))!
  expect(r.side).toBe('left');expect(r.h).toBe(300)
 })
 it('narrow type menu stacks in the unobstructed interval with a scrollable height',()=>{
  const r=placeTypeMenu(R(10,192,195,304),R(15,199,190,228),190,450,R(6,6,216,440),undefined,R(8,15,195,102))!
  expect(r.side).toBe('below');expect(r.h).toBeGreaterThan(50);expect(r.y+r.h).toBeLessThanOrEqual(440)
 })
})
