import {describe,it,expect,beforeAll} from 'vitest'
import {createRequire} from 'node:module'
import {buildBlockModel} from '../editor/block-model'
import {planBlockTransaction} from '../editor/block-transaction'
import {plainWholeGroup,wholeGroupMoveProof} from '../editor/block-group-selection'
const require=createRequire(import.meta.url)
let render
beforeAll(()=>{require('../node_modules/vditor/dist/js/lute/lute.min.js');const lute=globalThis.Lute.New();render=s=>lute.RenderJSON(s)})
const model=s=>{const r=buildBlockModel(s,7,render);if(!r.ok)throw Error(r.reason);return r.model}
const sel=(anchor,focus)=>({kind:'source',mode:'wysiwyg',anchor,focus})
describe('native complete group proof',()=>{
 it('uses exact ordinal even with repeated labels; directional offsets survive both reorder directions',()=>{
  const m=model('Start\n\nRepeated\n\nRepeated\n\nTail\n\nEnd')
  for(const backward of [false,true]){
   const a=m.blocks[1].start,b=m.blocks[2].end,s=sel(backward?b:a,backward?a:b)
   const g=plainWholeGroup(m,s,2);expect(g).toMatchObject({first:1,last:2})
   const p=planBlockTransaction(m,{first:1,last:2},{type:'move',before:backward?0:5},render)
   expect(p.ok).toBe(true)
   const proof=wholeGroupMoveProof(m,g,p);expect(proof.before).toEqual(s)
   const moved=backward?'Repeated\n\nRepeated\n\nStart\n\nTail\n\nEnd':'Start\n\nTail\n\nEnd\n\nRepeated\n\nRepeated'
   expect(p.expectedText).toBe(moved)
   expect(proof.after.anchor>proof.after.focus).toBe(backward)
   expect(moved.slice(Math.min(proof.after.anchor,proof.after.focus),Math.max(proof.after.anchor,proof.after.focus))).toBe('Repeated\n\nRepeated')
  }
 })
 it('rejects partial, wrong grip, collapsed, invalid bounds, and structured source',()=>{
  const m=model('Start\n\nAlpha\n\nBravo\n\nEnd'),a=m.blocks[1].start,b=m.blocks[2].end
  for(const [s,i] of [[sel(a+1,b),1],[sel(a,b-1),1],[sel(a,b),0],[sel(a,a),1],[sel(-1,b),1]])expect(plainWholeGroup(m,s,i)).toBeUndefined()
  const h=model('Start\n\nAlpha\n\n## Heading\n\nEnd')
  expect(plainWholeGroup(h,sel(h.blocks[1].start,h.blocks[2].end),1)).toBeUndefined()
  for(const raw of ['Start\r\n\r\nAlpha\r\n\r\nBravo','Start\n\n\nAlpha\n\nBravo','Start\n\n**Alpha**\n\nBravo','Start\n\nAlpha\nsecond line\n\nBravo']){
   const candidate=buildBlockModel(raw,7,render)
   if(candidate.ok){const blocks=candidate.model.blocks;expect(plainWholeGroup(candidate.model,sel(blocks[0].start,blocks.at(-1).end),0)).toBeUndefined()}
  }
  const g=plainWholeGroup(m,sel(a,b),1),p=planBlockTransaction(m,{first:1,last:2},{type:'move',before:0},render)
  expect(wholeGroupMoveProof({...m},g,p)).toBeUndefined()
  expect(wholeGroupMoveProof(m,{...g},p)).toBeUndefined()
  expect(wholeGroupMoveProof(m,g,{...p,expectedText:p.expectedText+'x'})).toBeUndefined()
 })
})
