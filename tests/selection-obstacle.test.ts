import {describe,expect,it} from 'vitest'
import {avoidSelectionObstacle,pairCompactStrip} from '../editor/selection-obstacle'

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
  expect(pairCompactStrip(view,selection,toolbar,strip)).toEqual(rect(473,100,544,212))
  expect(pairCompactStrip(view,selection,rect(80,100,265,212),rect(9,123,70,162))).toEqual(rect(9,100,70,212))
 })
 it('leaves distant, overlapping, vertically stacked, or taller panels independent',()=>{
  const view=rect(0,35,550,430),selection=rect(215,62,266,86),toolbar=rect(281.734,100,466.734,212)
  for(const strip of [rect(485,123,544,162),rect(450,123,530,162),rect(473,215,544,254),rect(473,50,544,212)])
   expect(pairCompactStrip(view,selection,toolbar,strip)).toBeUndefined()
 })
 it('does not enlarge a strip into the selection or past the writing viewport',()=>{
  const toolbar=rect(281,100,466,212),strip=rect(473,123,544,162)
  expect(pairCompactStrip(rect(0,35,550,430),rect(480,100,500,116),toolbar,strip)).toBeUndefined()
  expect(pairCompactStrip(rect(0,35,550,200),rect(215,62,266,86),toolbar,strip)).toBeUndefined()
 })
 it('restricts vertical submenu nudges to the side lane; no overlap if a complete lane fits',()=>{
  const p={x:328,y:80},size={w:202,h:210},lane=rect(328,6,530,500),anchor=rect(42,102,120,131)
  expect(avoidSelectionObstacle(p,size,lane,anchor,{box:rect(360,70,416,91),soft:false})).toEqual({x:328,y:97})
 })
})
