import {describe,it,expect} from 'vitest'
import {placeDensityMenu,densityStyle} from '../web/DocumentDensityMenu'

const box=(left:number,top:number,width:number,height:number)=>({left,top,width,height,right:left+width,bottom:top+height})
describe('density submenu intrinsic height',()=>{
  it.each([[-1,283],[0,284],[1,284],[70,284]])('fits available room (delta %i)',(delta,want)=>{
    const trigger=box(900,170,230,34),parent=box(895,40,240,170+284+delta-40)
    const p=placeDensityMenu(parent,trigger,0,284)
    expect(p).toEqual({kind:'side',left:721,top:170,width:168,height:want})
    expect(densityStyle(p!)).toMatchObject({height:undefined,maxHeight:want})
  })
  it('keeps inline fallback dimensions and rejects detached anchors',()=>{
    const parent=box(150,40,240,440),trigger=box(155,170,230,34)
    const p=placeDensityMenu(parent,trigger,0,284)
    expect(p).toEqual({kind:'inline',left:150,top:40,width:240,height:440})
    expect(densityStyle(p!)).toMatchObject({height:440,maxHeight:440})
    expect(placeDensityMenu(parent,box(155,30,230,34),0,284)).toBeUndefined()
    expect(placeDensityMenu(box(895,40,240,175),trigger,0,284)?.kind).toBe('inline')
  })
})