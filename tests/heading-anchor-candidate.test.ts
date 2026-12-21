import {expect,it} from 'vitest'
import {hasPossibleHeadingId} from '../editor/document-anchors'

it.each([
  '# Title {id}',
  '> ## Quoted {#Id}',
  '-  ### Nested {two words}',
  '  13. ### List title {custom-id}',
  'Setext {id}\n---\n',
  'Setext {id}\r\n===\r\n',
  '## Name {id} after\n',
])('detects a possible authored title anchor: %s',md=>expect(hasPossibleHeadingId(md)).toBe(true))

it('ordinary headings and large single-line code need no heading AST',()=>{
  const fence=String.fromCharCode(96).repeat(3)
  expect(hasPossibleHeadingId('# Ordinary heading\n\n'+fence+'js\n'+'{x},'.repeat(20_000)+'\n'+fence)).toBe(false)
})
