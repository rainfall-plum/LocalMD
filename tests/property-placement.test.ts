import {describe,expect,it} from 'vitest'
import {placeProperty,propertyInlineSize,propertySideGap} from '../editor/property-placement'

const rect=(left:number,top:number,right:number,bottom:number)=>({left,top,right,bottom})
const at=(left:number,top:number,right:number,bottom:number,selection=false)=>
  ({...rect(left,top,right,bottom),lineCenter:(top+bottom)/2,selection})

describe('editor property placement',()=>{
  it('scales only above the 20px floor, capping the reservation at 40px',()=>{
    expect([320,800,1100,1440,2560].map(w=>propertySideGap(rect(0,0,w,900)))).toEqual([20,20,27.5,36,40])
    expect(propertyInlineSize(rect(100,70,780,500))).toBe(656)
  })
  it('places the window to the right of content at the caret line center',()=>{
    const view=rect(0,40,1100,780), anchor=at(175,218,460,242)
    expect(placeProperty(view,anchor,{width:380,height:160},[])).toEqual({side:'beside',x:681.5,y:150,room:728})
  })
  it('keeps a common normal right edge across short titles and different form widths',()=>{
    const v=rect(0,40,1440,800)
    const first=placeProperty(v,at(150,212,390,240),{width:320,height:160},[])
    const later=placeProperty(v,at(150,212,620,240),{width:380,height:160},[])
    expect(first?.side).toBe('beside');expect(later?.side).toBe('beside')
    expect(first!.x+320).toBeCloseTo(1389.6)
    expect(later!.x+380).toBeCloseTo(1389.6)
    expect(placeProperty(v,at(150,212,994,240),{width:380,height:160},[]))
      .toMatchObject({side:'beside',x:1030})
  })
  it('does not accept an almost-fitting side position, or choose an empty left lane',()=>{
    const view=rect(0,50,800,900), anchor=at(500,340,620,370)
    const result=placeProperty(view,anchor,{width:169,height:120},[])
    expect(result).toMatchObject({side:'below',x:619,y:384})
  })
  it('biases down even when there is abundant empty space above',()=>{
    expect(placeProperty(rect(0,60,600,800),at(110,340,590,365),{width:380,height:140},[]))
      .toMatchObject({side:'below',x:208,y:379})
  })
  it('moves just past a neighboring interactive target when that lane can fit',()=>{
    const view=rect(0,60,700,800),anchor=at(180,220,410,244)
    const code=rect(116,263,665,382)
    expect(placeProperty(view,anchor,{width:380,height:132},[code]))
      .toMatchObject({side:'below',x:308,y:382})
  })
  it('keeps a useful scrolling lane below even when the whole form would fit above',()=>{
    const view=rect(0,60,600,600),anchor=at(110,475,590,503)
    expect(placeProperty(view,anchor,{width:380,height:168},[]))
      .toMatchObject({side:'below',x:208,y:517,room:77})
  })
  it('flips above only when the lower side is cramped or blocked',()=>{
    const view=rect(0,70,650,680),anchor=at(120,440,600,469),panel={width:380,height:125}
    expect(placeProperty(view,anchor,panel,[rect(175,530,620,668)]))
      .toMatchObject({side:'above',x:258,y:301})
    expect(placeProperty(view,at(120,626,610,650),panel,[]))
      .toMatchObject({side:'above',x:258,y:487})
  })
  it('uses the editor pane, not assumed iframe-left and window-bottom coordinates',()=>{
    const offset=rect(30,80,700,480)
    expect(placeProperty(offset,at(100,300,620,320),{width:380,height:120},[]))
      .toMatchObject({side:'below',x:308,y:334})
  })
  it('gives a short form a native scrolling lane, without covering a large selection',()=>{
    const view=rect(0,65,320,235),panel={width:296,height:166}
    expect(placeProperty(view,at(35,150,290,172),panel,[]))
      .toMatchObject({side:'below',x:12,y:186,room:43})
    expect(placeProperty(view,at(42,32,296,216,true),panel,[])).toBeUndefined()
  })
  it('can preserve the field in a very short iframe without overlapping the current line',()=>{
    const view=rect(0,66,320,135)
    expect(placeProperty(view,at(18,88,212,110),{width:296,height:105},[]))
      .toMatchObject({side:'above',x:12,y:6,room:68})
  })
  it('keeps valid clearance and containment across the generated viewport grid',()=>{
    const counts={beside:0,below:0,above:0,hidden:0}
    let checked=0
    for(const w of [320,390,640,800,1100,1440,2560])for(const h of [125,300,720])
    for(const targetWidth of [.25,.56,.94])for(const lineHeight of [24,58])
    for(const lineAt of [.08,.42,.91])for(const formHeight of [62,180,312])
    for(const occupied of [false,true]){
      const view=rect(9,36,9+w,36+h)
      const width=Math.min(380,propertyInlineSize(view))
      const top=view.top+Math.min(h-lineHeight-2,h*lineAt)
      const target=at(view.left+20,top,view.left+w*targetWidth,top+lineHeight,lineHeight===58)
      const obstacles=occupied?[rect(view.left+w*.51,target.bottom+28,view.right-10,target.bottom+112)]:[]
      const form={width,height:formHeight}
      const p=placeProperty(view,target,form,obstacles)
      checked++
      if(!p){counts.hidden++;continue}
      counts[p.side]++
      const bottom=p.y+Math.min(p.room,formHeight),right=p.x+width
      const id={w,h,lineAt,targetWidth,occupied,lineHeight,formHeight,side:p.side}
      expect(p.x,JSON.stringify(id)).toBeGreaterThanOrEqual(view.left+12)
      expect(right,JSON.stringify(id)).toBeLessThanOrEqual(view.right-12+1e-7)
      expect(p.y,JSON.stringify(id)).toBeGreaterThanOrEqual(6)
      expect(bottom,JSON.stringify(id)).toBeLessThanOrEqual(view.bottom-6+1e-7)
      expect(obstacles.some(o=>p.x<o.right&&o.left<right&&p.y<o.bottom&&o.top<bottom),JSON.stringify(id)).toBe(false)
      if(p.side==='beside')expect(p.x-target.right,JSON.stringify(id)).toBeGreaterThanOrEqual(propertySideGap(view)-1e-7)
      else{
        expect(right,JSON.stringify(id)).toBeCloseTo(view.right-12)
        if(p.side==='below')expect(p.y-target.bottom,JSON.stringify(id)).toBeGreaterThanOrEqual(14-1e-7)
        else expect(target.top-bottom,JSON.stringify(id)).toBeGreaterThanOrEqual(14-1e-7)
      }
    }
    expect(checked).toBe(2268)
    expect(Object.values(counts).every(n=>n>0)).toBe(true)
  })
})
