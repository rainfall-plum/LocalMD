import {describe,it,expect} from 'vitest'
import {foldBodyOwnsEndpoint} from '../editor/folds'
const n=()=>({}) as Node
const body=(...nodes:Node[]):Pick<Node,'contains'>=>({contains:node=>node!==null&&nodes.includes(node)})
describe('fold close selection ownership',()=>{
 it('relocates either directional endpoint in a closed body, including nested content',()=>{
  const title=n(),outside=n(),deep=n(),sibling=n(),bodies=[body(sibling),body(deep)]
  expect(foldBodyOwnsEndpoint(bodies,deep,deep)).toBe(true)
  expect(foldBodyOwnsEndpoint(bodies,outside,deep)).toBe(true)
  expect(foldBodyOwnsEndpoint(bodies,deep,outside)).toBe(true)
  expect(foldBodyOwnsEndpoint(bodies,title,sibling)).toBe(true)
 })
 it('leaves both outside endpoints (including a title selection) alone',()=>{
  const title=n(),a=n(),b=n(),deep=n(),bodies=[body(deep)]
  expect(foldBodyOwnsEndpoint(bodies,title,title)).toBe(false)
  expect(foldBodyOwnsEndpoint(bodies,a,b)).toBe(false)
  expect(foldBodyOwnsEndpoint([],deep,deep)).toBe(false)
 })
})
