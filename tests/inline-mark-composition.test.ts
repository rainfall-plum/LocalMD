import {createRequire} from 'node:module'
import {describe,it,expect} from 'vitest'
import {buildBlockModel} from '../editor/block-model'
import {prepareInlineRows,planRowFormatting,rowSelectionAfter,rowFormattingPressed,type RowAction} from '../editor/selection-conversion'
const req=createRequire(import.meta.url);req('vditor/dist/js/lute/lute.min.js')
const l=(globalThis as any).Lute.New(),render=(s:string)=>l.RenderJSON(s)
const slash=String.fromCharCode(92),tick=String.fromCharCode(96)
const broken=tick+'today='+slash+tick+'date +%F'+slash+tick+' tail.'
const ordinary='Alpha '+tick+'code'+tick+' tail.'
const atomTree=(n:any):unknown[]=>n.Type==='NodeCodeSpan'||n.Type==='NodeBackslash'?[n]:(n.Children??[]).flatMap(atomTree)
function prepare(s:string,pick:{start:number;end:number}){
 const r=buildBlockModel(s,5,render);if(!r.ok)throw Error(r.reason)
 const parts=prepareInlineRows(r.model,pick)??prepareInlineRows(r.model,pick,undefined,undefined,false,true)
 if(!parts)throw Error('missing mark owner')
 return {m:r.model,parts}
}
describe('delimiter composition without changing opaque inline atoms',()=>{
 const combos=[['bold','strike'],['italic','strike'],['strike','bold'],['strike','italic']] as const
 for(const body of [ordinary,broken])for(const [first,second] of combos)it(body===ordinary?first+' → '+second+' code':first+' → '+second+' code+escape',()=>{
  const src='- Keep\n- '+body+'\n- End',pick={start:src.indexOf(body),end:src.indexOf(body)+body.length}
  const p=prepare(src,pick),a=planRowFormatting(p.m,p.parts,first,render)!
  expect(a).toBeDefined()
  const secondPick=rowSelectionAfter(a,pick)!,p2=prepare(a.expectedText,secondPick)
  const preview=planRowFormatting(p2.m,p2.parts,second,render,true),b=planRowFormatting(p2.m,p2.parts,second,render)!
  expect(b).toBeDefined();expect(preview?.expectedText).toBe(b.expectedText)
  expect(b.expectedText.startsWith('- Keep\n- ')).toBe(true);expect(b.expectedText.endsWith('\n- End')).toBe(true)
  expect(atomTree(JSON.parse(render(b.expectedText)))).toEqual(atomTree(JSON.parse(render(src))))
  const thirdPick=rowSelectionAfter(b,secondPick)!,p3=prepare(b.expectedText,thirdPick)
  expect(rowFormattingPressed(p3.parts,first)).toBe(true);expect(rowFormattingPressed(p3.parts,second)).toBe(true)
  const c=planRowFormatting(p3.m,p3.parts,second,render)!
  expect(c).toBeDefined()
  const p4=prepare(c.expectedText,rowSelectionAfter(c,thirdPick)!)
  expect(rowFormattingPressed(p4.parts,first)).toBe(true);expect(rowFormattingPressed(p4.parts,second)).toBe(false)
  expect(atomTree(JSON.parse(render(c.expectedText)))).toEqual(atomTree(JSON.parse(render(src))))
 })
 it('does not rewrite a partially selected existing star wrapper into underscores',()=>{
  const s='**Keep Alpha '+tick+'code'+tick+' tail. Suffix**',pick={start:s.indexOf('Alpha'),end:s.indexOf(' Suffix')},p=prepare(s,pick)
  const result=planRowFormatting(p.m,p.parts,'strike',render)
  if(result)expect(result.expectedText).not.toContain('__')
 })
 it('never rewrites an unrelated existing marker when resolving a selected punctuation wrapper',()=>{
  const s='**Unselected**\n\n**'+ordinary+'**',pick={start:s.indexOf(ordinary),end:s.indexOf(ordinary)+ordinary.length},p=prepare(s,pick)
  const plan=planRowFormatting(p.m,p.parts,'strike',render)
  expect(plan?.expectedText.startsWith('**Unselected**\n\n')).toBe(true)
  expect(atomTree(JSON.parse(render(plan!.expectedText)))).toEqual(atomTree(JSON.parse(render(s))))
 })
})
