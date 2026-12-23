// Library invariants, not clipboard/browser evidence. Actual Chrome paste is
// covered by tests/code-paste.browser.mjs.
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { codeLiteralRisk } from '../editor/code-paste'
const require=createRequire(import.meta.url)
require('vditor/dist/js/lute/lute.min.js')
const codec=globalThis.Lute.New()
const ticks=String.fromCharCode(96),zw='\u200b'
function decoded(source,value) {
  const html=codec.Md2VditorDOM(source).replace('QAANCHOR',()=>value)
  const md=codec.VditorDOM2Md(html)
  const dom=codec.Md2VditorDOM(md)
  return dom.match(/<code(?: [^>]*)?>([\s\S]*?)<\/code>/)?.[1]
}
const p='LEFT '+ticks+'QAANCHOR'+ticks+' RIGHT'
const table='| C | D |\n|---|---|\n| LEFT '+ticks+'QAANCHOR'+ticks+' RIGHT | NEIGHBOR |'
const fence=ticks.repeat(3)+'txt\nQAANCHOR\n'+ticks.repeat(3)
describe('code paste: isolate lossy Lute normalization',()=>{
  it.each(['a\u200bb','a\u0000b'])('declines an incoming discarded character, even in a fence: %j',value=>{
    expect(codeLiteralRisk(value,value,false,false)).toBe('reject')
    expect(codeLiteralRisk(value,value,true,false)).toBe('reject')
    expect(decoded(p,value)).toBe(zw+'ab')
    expect(decoded(fence,value)).toBe('ab\n')
  })
  it.each([' A ','  A  '])('witnesses symmetric whitespace rather than dropping it: %j',value=>{
    expect(codeLiteralRisk(value,zw+value,false,false)).toBe('probe')
    expect(decoded(p,value)).toBe(zw+value.slice(1,-1))
    expect(codeLiteralRisk(value,value,true,false)).toBe('none')
    expect(decoded(fence,value)).toBe(value+'\n')
  })
  it('the witness must use a GFM cell, not an isolated paragraph',()=>{
    for(const value of ['A\\|B','A\\\\|B']){
      expect(codeLiteralRisk(value,value,false,true)).toBe('probe')
      expect(codeLiteralRisk(value,value,false,false)).toBe('none')
      expect(decoded(p,value)).toBe(zw+value)
      expect(decoded(table,value)).toBe(zw+value.replace('\\|','|'))
    }
    expect(codeLiteralRisk('|',zw+'A\\|B',false,true)).toBe('probe')
  })
  it.each(['A','A ',' A','   ','A|B','a\u200cb','a\u200db','e\u0301','\ud83d\udc69\u200d\ud83d\udcbb','x'.repeat(70000)])('leaves representable ordinary inline data on the fast path (%#)',value=>{
    expect(codeLiteralRisk(value,zw+value,false,true)).toBe('none')
    expect(decoded(p,value)).toBe(zw+value)
  })
  it('preserves tab-only padded text where the risk probe passes',()=>{
    const value=' \t '
    expect(codeLiteralRisk(value,zw+value,false,false)).toBe('probe')
    expect(decoded(p,value)).toBe(zw+value)
  })
})
