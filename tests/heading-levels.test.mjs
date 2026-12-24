import {expect,it,beforeAll} from 'vitest'
import {createRequire} from 'node:module'
import {changeHeadingLevels,sameHeadingDocument} from '../editor/heading-levels'
const require=createRequire(import.meta.url)
let render
beforeAll(()=>{require('../node_modules/vditor/dist/js/lute/lute.min.js');const l=globalThis.Lute.New();l.SetHeadingID(true);render=s=>l.RenderJSON(s)})
const apply=(md,action,baseline=md)=>changeHeadingLevels(md,baseline,action,render)
const md=[1,2,3,4,5,6].map(i=>'#'.repeat(i)+' Title '+i).join('\n\n')+'\n'
const levels=(s)=>[...s.matchAll(/^(#+) Title/gm)].map(m=>m[1].length)
it('saturates each exact heading separately and resets instead of reversing arithmetic',()=>{
  const first=apply(md,'promote'),second=apply(first.text,'promote',md),down=apply(second.text,'demote',md)
  expect(levels(first.text)).toEqual([1,1,2,3,4,5])
  expect(levels(second.text)).toEqual([1,1,1,2,3,4])
  expect(levels(down.text)).toEqual([2,2,2,3,4,5])
  expect(apply(down.text,'reset',md).text).toBe(md)
  expect(apply('# Single','promote').changed).toBe(0)
  expect(apply('###### Single','demote').changed).toBe(0)
})
it('edits only real Markdown heading source spans, not YAML, HTML, indented or fenced code',()=>{
  const source='---\n# YAML\n---\n\n## **Bold** [link](#anchor) {anchor}\n\n> ### Quote\n\n- #### List\n\n~~~~md\n# fence\n~~~\n## still fence\n~~~~\n\n    ### indented\n\n<!--\n## comment\n-->\n\n#not-heading\n\n####### Not_heading\n\n| # cell | X |\n|---|---|\n| ## literal | Y |\n'
  const want=source.replace('## **Bold**','# **Bold**').replace('> ### Quote','> ## Quote').replace('- #### List','- ### List')
  const result=apply(source,'promote');expect(result.text).toBe(want);expect(result.changed).toBe(3)
  expect(sameHeadingDocument(source,want,[1,2,3],render)).toBe(true)
})
it('preserves exact Setext and ATX content, including terminal literal hash, no terminal newline and UTF16 selection',()=>{
  expect(apply('Heading\n---\n','promote').text).toBe('Heading\n===\n')
  const source='Name #\n---',d=apply(source,'demote');expect(d.text).toBe('### Name # #')
  expect(d.text.slice(d.mapPosition(0),d.mapPosition(6))).toBe('Name #')
  expect(apply('##\tA ###\n\n##\n','promote').text).toBe('#\tA ###\n\n#\n')
  expect(()=>apply('## Before\n\nFirst\nSecond\n---\n','demote')).toThrow(/无损/)
})
it('matches unique title IDs and repeated titles by context; retains new text and skips unprovable titles',()=>{
  const old='Left A\n\n## Same\n\nA body\n\nLeft B\n\n##### Same\n\nB body\n\n### Old {id}\n\nTail\n'
  const now='Left B\n\n# Same\n\nB body\n\nLeft A\n\n###### Same\n\nA body\n\n# New name {id}\n\nTail\n\n###### Added\n'
  const expected=now.replace('# Same','##### Same').replace('###### Same','## Same').replace('# New name','### New name')
  const r=apply(now,'reset',old);expect(r.text).toBe(expected);expect(r.unmatched).toBe(1)
  const renamed='Left\n\n###### Changed text\n\nRight\n'
  expect(apply(renamed,'reset','Left\n\n## Original text\n\nRight\n').text).toBe('Left\n\n## Changed text\n\nRight\n')
})
it('an identical accepted reset never parses or changes the document',()=>{
  const source='# Title\n\nUnchanged '.repeat(25000)
  let parses=0
  const r=changeHeadingLevels(source,source,'reset',()=>{parses++;throw Error('must not parse an identical baseline')})
  expect(r.text).toBe(source);expect(r.changed).toBe(0);expect(r.unmatched).toBe(0);expect(parses).toBe(0)
})
it('fallback AST validation still rejects non-heading changes and wrong target levels',()=>{
  const original='## Title\n\nKeep this body.\n',next='# Title\n\nKeep this body.\n'
  expect(sameHeadingDocument(original,next,[1],render)).toBe(true)
  expect(sameHeadingDocument(original,next.replace('Keep','Alter'),[1],render)).toBe(false)
  expect(sameHeadingDocument(original,next,[2],render)).toBe(false)
})
it('reuses only the exact accepted baseline title index; still validates current/candidate AST',()=>{
  const cache={},base='## A\n\nBefore.\n\n### B\n\nAfter.\n'
  const promote=changeHeadingLevels(base,base,'promote',render,cache)
  expect(promote.directAtx).toBe(true);expect(promote.beforeLevels).toEqual([2,3])
  let calls=0;const counted=s=>{calls++;return render(s)}
  expect(changeHeadingLevels(promote.text,base,'reset',counted,cache).text).toBe(base)
  expect(calls).toBe(3) // current, verified offsets, final AST; baseline index already known
  calls=0;const external=base.replace('## A','#### A')
  expect(changeHeadingLevels(promote.text,external,'reset',counted,cache).text).toBe(external)
  expect(calls).toBe(5) // changed accepted baseline must be re-parsed and re-probed
  expect(changeHeadingLevels('Setext\n---\n',undefined,'demote',render).directAtx).toBe(false)
})
it('keeps heading adjustment bounded for ordinary multi-heading documents',()=>{
  const source=Array.from({length:250},(_,i)=>'## Heading '+i+'\n\nSynthetic body '+i+'\n').join('\n')
  const r=apply(source,'promote');expect(r.changed).toBe(250);expect(r.text).toBe(source.replaceAll('## Heading','# Heading'))
  expect(apply(r.text,'reset',source).text).toBe(source)
})
