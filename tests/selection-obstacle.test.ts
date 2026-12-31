import {describe,it,expect} from 'vitest'
import {placeSelectionPair,placeTypeMenu} from '../editor/selection-obstacle'

const R=(left:number,top:number,right:number,bottom:number)=>({left,top,right,bottom})
const s={w:185,h:112},p={x:359,y:100},v=R(6,47,544,424),text=R(398,63,436,86)
const hit=(a:ReturnType<typeof R>,b:ReturnType<typeof R>)=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom
describe('joint selection and native popup layout',()=>{
 it('preserves both independent anchor positions if genuinely separate',()=>{
  const n=R(473,235,544,274),a={x:105,y:100},r=placeSelectionPair(a,s,v,text,n)
  expect(r).toEqual({kind:'natural',palette:a,native:{x:473,y:235}})
 })
 it('clears the observed compact strip by stacking at the common right edge, keeping original sizes',()=>{
  const r=placeSelectionPair(p,s,v,text,R(473,123,544,162))
  expect(r.kind).toBe('stack');expect(r.palette.x+s.w).toBe(r.native.x+71)
  expect(Math.max(r.native.y-r.palette.y-s.h,r.palette.y-r.native.y-39)).toBe(8)
 })
 it('also separates touching popups and aligns already separated horizontal neighbors without changing their 8 px gap',()=>{
  const n=R(300,120,371,159)
  expect(placeSelectionPair({x:114,y:125},s,v,text,n).kind).toBe('row')
  expect(placeSelectionPair({x:107,y:125},s,v,text,n)).toEqual({kind:'row',palette:{x:107,y:125},native:{x:300,y:125}})
 })
 it('keeps both controls within either viewport edge and stacks a real overlap',()=>{
  const view=R(6,6,600,430),sel=R(250,20,310,46)
  for(const [x,px] of [[6,10],[515,380]]){
   const r=placeSelectionPair({x:px,y:120},s,view,sel,R(x,107,x+72,146))
   expect(r.kind).toBe('stack');expect(r.palette.x+s.w).toBe(r.native.x+72)
   expect(r.palette.x).toBeGreaterThanOrEqual(view.left);expect(r.native.x+72).toBeLessThanOrEqual(view.right)
   expect(Math.max(r.palette.y-r.native.y-39,r.native.y-r.palette.y-s.h)).toBe(8)
  }
 })
 it('keeps a diagonal pair at its exact natural coordinates even near the screen edge',()=>{
  const p={x:7.25,y:18.5},panel=R(201.25,142.75,276.25,182.75),view=R(6,6,550,400),sel=R(300,8,320,24)
  expect(placeSelectionPair(p,s,view,sel,panel)).toEqual({kind:'natural',palette:p,native:{x:201.25,y:142.75}})
 })
 it('right-aligns upper/lower panes without changing the natural vertical separation',()=>{
  const p={x:210,y:100},panel=R(230,246,302,285),view=R(6,6,544,424),sel=R(10,35,35,60)
  expect(placeSelectionPair(p,s,view,sel,panel)).toEqual({kind:'stack',palette:p,native:{x:323,y:246}})
  const reversed=placeSelectionPair({x:210,y:246},s,view,sel,R(230,100,302,139))
  expect(reversed).toEqual({kind:'stack',palette:{x:210,y:246},native:{x:323,y:100}})
 })
 it('chooses a safe common right edge instead of covering a native control',()=>{
  const p={x:210,y:100},panel=R(230,246,302,285),view=R(6,6,544,424),sel=R(10,35,35,60),guard=R(330,240,544,300)
  const r=placeSelectionPair(p,s,view,sel,panel,[guard]);expect(r.kind).toBe('stack')
  expect(r.palette.x+s.w).toBe(r.native.x+72);expect(r.native.x+72).toBeLessThanOrEqual(guard.left)
  expect(r.palette.y).toBe(p.y);expect(r.native.y).toBe(panel.top)
  expect(hit(R(r.native.x,r.native.y,r.native.x+72,r.native.y+39),guard)).toBe(false)
 })
 it('does not align a safe pair when doing so would obscure a selection or protected hit target',()=>{
  const p={x:210,y:100},panel=R(230,246,302,285),view=R(6,6,544,424)
  expect(placeSelectionPair(p,s,view,R(6,75,210,225),panel,[R(303,240,544,300)])).toEqual({kind:'natural',palette:p,native:{x:230,y:246}})
 })
 it('top-aligns left/right panes without changing the horizontal gap, either orientation',()=>{
  const p={x:100,y:130},panel=R(310,110,382,149),view=R(6,6,544,424),sel=R(10,35,35,60)
  expect(placeSelectionPair(p,s,view,sel,panel)).toEqual({kind:'row',palette:p,native:{x:310,y:130}})
  expect(placeSelectionPair({x:210,y:130},s,view,sel,R(100,110,172,149))).toEqual({kind:'row',palette:{x:210,y:130},native:{x:100,y:130}})
 })
 it('top-aligns independently positioned panes at a safe common top edge',()=>{
  const p={x:100,y:130},panel=R(310,110,382,149),view=R(6,6,544,424),sel=R(10,35,35,60),guard=R(300,150,390,185)
  const r=placeSelectionPair(p,s,view,sel,panel,[guard]);expect(r.kind).toBe('row')
  expect(r.palette.y).toBe(r.native.y);expect(r.native.y+39).toBeLessThanOrEqual(guard.top)
  expect(r.palette.x).toBe(p.x);expect(r.native.x).toBe(panel.left)
 })
 it('falls back to an actual row if the available height cannot fit both natural sizes stacked',()=>{
  const view=R(6,6,550,145),r=placeSelectionPair({x:280,y:12},s,view,R(6,8,48,27),R(360,50,432,89))
  expect(r.kind).toBe('row');expect(r.native.y).toBe(r.palette.y)
  expect(Math.max(r.native.x-r.palette.x-s.w,r.palette.x-r.native.x-72)).toBe(8)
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
  expect(r.kind).toBe('stack');expect(r.palette.x).toBeGreaterThan(425);expect(r.palette.x+s.w).toBe(r.native.x+79)
 })
 it('rechecks all four free-space projection cases across a 960-point fractional geometry matrix',()=>{
  let seed=0x6d2b79f5
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/2**32)
  const count=[0,0,0,0]
  for(let i=0;i<960;i++){
   const s={w:90+90*random(),h:72+45*random()},nw=48+94*random(),nh=32+100*random()
   const v=R(6.25,6.5,640+600*random(),520+310*random()),text=R(10,8,40,25)
   const p={x:60+115*random(),y:70+80*random()},dx=8+70*random(),dy=8+70*random()
   const kind=i%4,nx=kind===0||kind===2?p.x+s.w+dx:p.x+s.w*.45,
     ny=kind===0||kind===1?p.y+s.h+dy:p.y+s.h*.38
   const n=R(nx,ny,nx+nw,ny+nh),r=placeSelectionPair(p,s,v,text,n)
   if(kind===0){
    expect(r).toEqual({kind:'natural',palette:p,native:{x:nx,y:ny}})
   }else if(kind===1){
    expect(r.kind).toBe('stack');expect(r.palette.y).toBe(p.y);expect(r.native.y).toBe(ny);expect(r.palette.x+s.w).toBeCloseTo(r.native.x+nw,7)
   }else if(kind===2){
    expect(r.kind).toBe('row');expect(r.palette.x).toBe(p.x);expect(r.native.x).toBe(nx);expect(r.palette.y).toBeCloseTo(r.native.y,7)
   }else{
    expect(r.kind).toBe('stack');expect(r.palette.x+s.w).toBeCloseTo(r.native.x+nw,7)
    expect(Math.max(r.palette.y-r.native.y-nh,r.native.y-r.palette.y-s.h)).toBeCloseTo(8,7)
   }
   count[kind]++
  }
  expect(count).toEqual([240,240,240,240])
 })
 it('checks 1200 deterministic narrow/large fractional rectangles and protected obstacles',()=>{
  let seed=0x56412b7f
  const random=()=>((seed=Math.imul(seed,1103515245)+12345>>>0)/2**32)
  const maxArea=(a:ReturnType<typeof R>,b:ReturnType<typeof R>)=>Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top))
  let safe=0,defer=0
  const counts={natural:0,row:0,stack:0,offset:0,defer:0}
  for(let i=0;i<1200;i++){
   const v=R(6.125,6.375,166+1040*random(),146+780*random()),vw=v.right-v.left,vh=v.bottom-v.top
   const s={w:Math.min(vw,100+100*random()),h:Math.min(vh,80+65*random())}
   const nw=Math.min(vw,44+205*random()),nh=Math.min(vh,32+220*random())
   const randomBox=(w:number,h:number)=>{const x=v.left+(vw-w)*random(),y=v.top+(vh-h)*random();return R(x,y,x+w,y+h)}
   const a=randomBox(s.w,s.h),b=randomBox(nw,nh),p={x:a.left,y:a.top},n={x:b.left,y:b.top}
   const text=randomBox(Math.min(vw,25+vw*.8*random()),Math.min(vh,15+vh*.4*random()))
   const guards=Array.from({length:i%4},()=>randomBox(Math.min(vw,20+110*random()),Math.min(vh,25+50*random())))
   const lane=i%3===0?'left':i%3===1?'right':undefined
   const result=placeSelectionPair(p,s,v,text,b,guards,lane);counts[result.kind]++
   expect(placeSelectionPair(p,s,v,text,b,guards,lane)).toEqual(result)
   const r=R(result.palette.x,result.palette.y,result.palette.x+s.w,result.palette.y+s.h),q=R(result.native.x,result.native.y,result.native.x+nw,result.native.y+nh)
   const gap=(u:ReturnType<typeof R>,v:ReturnType<typeof R>)=>Math.max(u.left-v.right,v.left-u.right,u.top-v.bottom,v.top-u.bottom)
   if(result.kind==='defer'){expect(gap(a,b)).toBeLessThan(8);defer++;continue}
   safe++
   expect(gap(r,q)).toBeGreaterThanOrEqual(7.98-1e-8)
   for(const box of [r,q]){
    expect(box.left).toBeGreaterThanOrEqual(v.left-.02);expect(box.right).toBeLessThanOrEqual(v.right+.02)
    expect(box.top).toBeGreaterThanOrEqual(v.top-.02);expect(box.bottom).toBeLessThanOrEqual(v.bottom+.02)
   }
   expect(maxArea(r,text)+maxArea(q,text)).toBeLessThanOrEqual(maxArea(a,text)+maxArea(b,text)+.2+1e-6)
   for(const g of guards){expect(maxArea(r,g)).toBeLessThanOrEqual(maxArea(a,g)+.100001);expect(maxArea(q,g)).toBeLessThanOrEqual(maxArea(b,g)+.100001)}
   if(result.kind==='natural'){expect(result.palette).toEqual(p);expect(result.native).toEqual(n)}
   if(result.kind==='row')expect(result.palette.y).toBeCloseTo(result.native.y,8)
  }
  expect(safe+defer).toBe(1200);expect(safe).toBeGreaterThan(600)
  // Counts expose which paths the seed exercises rather than quietly
  // claiming a brute-force proof for layouts that intentionally defer.
  console.log('deterministic constrained geometry',counts)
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
