import {describe,expect,it} from 'vitest'
import {avoidSelectionObstacle,pairSelectionPanels} from '../editor/selection-obstacle'

const rect=(left:number,top:number,right:number,bottom:number)=>({left,right,top,bottom})
const size={w:185,h:112},preferred={x:359,y:100}
const view=rect(6,47,544,424),anchor=rect(398,63,436,86)
describe('selection palette and native block controls',()=>{
 it('clears the observed 71-by-39 list strip without covering selected text',()=>{
  const p=avoidSelectionObstacle(preferred,size,view,anchor,{box:rect(473,123,544,162),soft:false})
  expect(p).toEqual({x:359,y:168})
 })
 it('retains the unmodified anchor if its original lane is already clear',()=>{
  expect(avoidSelectionObstacle({x:105,y:100},size,view,anchor,{box:rect(473,123,544,162),soft:false})).toEqual({x:105,y:100})
  expect(avoidSelectionObstacle(preferred,size,view,anchor,undefined)).toBe(preferred)
 })
 it('never moves a palette over the selection to free a strip in a tiny viewport',()=>{
  const p={x:6,y:120}
  expect(avoidSelectionObstacle(p,size,rect(6,50,191,232),rect(6,50,191,119),{box:rect(20,130,60,200),soft:false})).toBe(p)
 })
 it('may overlap a large table, while nudging off the movement buttons when nearby',()=>{
  const p={x:100,y:260},view=rect(6,6,544,424),anchor=rect(20,220,85,245)
  expect(avoidSelectionObstacle(p,size,view,anchor,{box:rect(70,271,103,300),soft:true})).toEqual({x:109,y:260})
  expect(avoidSelectionObstacle(p,size,view,anchor,{box:rect(128,285,191,321),soft:true})).toBe(p)
 })
 it('maintains multiline leading-line alignment when a horizontal nudge still fits its side lane',()=>{
  const p={x:1030,y:50},view=rect(6,6,1224,650),anchor=rect(75,62,425,178)
  // Going below the compact movement strip costs less than shifting left,
  // but the ordinary multiline geometry intentionally stays top-aligned.
  expect(avoidSelectionObstacle(p,size,view,anchor,{box:rect(1145,68,1224,112),soft:false},'right')).toEqual({x:954,y:50})
  expect(avoidSelectionObstacle(p,size,view,anchor,{box:rect(1145,68,1224,112),soft:false})).toEqual({x:1030,y:118})
 })
 it('pairs real horizontally adjacent action strips to the palette height',()=>{
  const view=rect(0,35,550,430),selection=rect(215,62,266,86),toolbar=rect(281.734,100,466.734,212),strip=rect(473,123,544,162)
  expect(pairSelectionPanels(view,selection,toolbar,strip,[])).toEqual({toolbar,panel:rect(473,100,544,212)})
 })
 it('aligns distant short panels without moving the natural selection palette across the page',()=>{
  const view=rect(0,35,1280,720),selection=rect(160,140,226,161),toolbar=rect(242,175,427,287),strip=rect(1126,131,1229,170)
  expect(pairSelectionPanels(view,selection,toolbar,strip,[])).toEqual({toolbar,panel:rect(1126,175,1229,287)})
 })
 it('fits overlapping horizontal lanes with one shared top while retaining multiline selection clearance',()=>{
  const view=rect(6,35,814,600),selection=rect(33,117,506,175),toolbar=rect(619,105,804,217),strip=rect(711,70,814,109)
  const pair=pairSelectionPanels(view,selection,toolbar,strip,[],'right')
  expect(pair).toBeDefined();expect(pair!.toolbar.left).toBeGreaterThanOrEqual(selection.right+16)
  expect(pair!.toolbar.top).toBe(toolbar.top);expect(pair!.panel.top).toBe(toolbar.top)
  expect(pair!.toolbar.right+6<=pair!.panel.left||pair!.panel.right+6<=pair!.toolbar.left).toBe(true)
 })
 it('preserves the palette anchor when the native strip can move to its other edge',()=>{
  const view=rect(6,35,544,424),selection=rect(398,63,436,86),toolbar=rect(359,100,544,212),strip=rect(473,123,544,162)
  expect(pairSelectionPanels(view,selection,toolbar,strip,[])).toEqual({toolbar,panel:rect(282,100,353,212)})
 })
 it('does not pair if the complete native controls cannot fit beside the palette',()=>{
  const view=rect(0,35,390,700),selection=rect(17,83,134,121),toolbar=rect(150,251,335,363)
  expect(pairSelectionPanels(view,selection,toolbar,rect(12,135,378,245),[])).toBeUndefined()
  expect(pairSelectionPanels(view,selection,toolbar,rect(12,135,90,255),[])).toBeUndefined()
  expect(pairSelectionPanels(rect(0,35,200,700),selection,rect(6,251,191,363),rect(7,135,86,178),[])).toBeUndefined()
 })
 it('avoids a hanging task checkbox / interactive hit target across the whole aligned row',()=>{
  const view=rect(6,35,544,424),selection=rect(215,62,266,86),toolbar=rect(281,100,466,212),strip=rect(473,123,544,162),checkbox=rect(484,175,499,190)
  const pair=pairSelectionPanels(view,selection,toolbar,strip,[checkbox])
  expect(pair).toBeDefined();expect(pair!.panel.right<=checkbox.left||pair!.panel.left>=checkbox.right||pair!.panel.bottom<=checkbox.top||pair!.panel.top>=checkbox.bottom).toBe(true)
 })
 it('restricts vertical submenu nudges to the side lane; no overlap if a complete lane fits',()=>{
  const p={x:328,y:80},size={w:202,h:210},lane=rect(328,6,530,500),anchor=rect(42,102,120,131)
  expect(avoidSelectionObstacle(p,size,lane,anchor,{box:rect(360,70,416,91),soft:false})).toEqual({x:328,y:97})
 })
})
