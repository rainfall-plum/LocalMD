import {describe,expect,it} from 'vitest'
import {generateContents} from '../web/outlineText'

const start='<!-- localmd:toc:start -->',end='<!-- localmd:toc:end -->'
const block=(doc:string)=>doc.slice(doc.indexOf(start),doc.indexOf(end)+end.length)

describe('source table of contents matches rendered headings',()=>{
  it('links emphasis and duplicates in document order without removing identifier underscores',()=>{
    const input='# Doc\n\n## _Read me_\n## __Read **me**__\n## read_me\n## Read me\n'
    const toc=block(generateContents(input))
    expect(toc).toContain('[Read me](#read-me)')
    expect(toc).toContain('[Read me](#read-me-1)')
    expect(toc).toContain('[read\\_me](#read_me)')
    expect(toc).toContain('[Read me](#read-me-2)')
  })
  it('keeps literal formatting and escaped characters from becoming link markup',()=>{
    const input=['# Doc','## \x60x*y\x60 and \x60a_b\x60','## \\_literal\\_','## \x60\x60 a\x60b \x60\x60','## 3 > 2 * 1'].join('\n')
    const toc=block(generateContents(input))
    expect(toc).toContain('[x\\*y and a\\_b](#xy-and-a_b)')
    expect(toc).toContain('[\\_literal\\_](#_literal_)')
    expect(toc).toContain('[a\\\x60b](#ab)')
    expect(toc).toContain('[3 > 2 \\* 1]')
  })
  it('ignores block comments and fences including markers written as examples',()=>{
    const example=['<!--','## Hidden',start,'~~~','-->','','~~~md','<!--',end,'## Hidden too','~~~','## Visible']
    const input='# Doc\n\n'+example.join('\n')+'\n'
    const result=generateContents(input)
    expect(block(result)).not.toContain('Hidden')
    expect(block(result)).toContain('[Visible](#visible)')
    expect(result.endsWith(example.join('\n')+'\n')).toBe(true)
    expect(generateContents(result)).toBe(result)
  })
  it('places the TOC after an initial setext h1 and keeps exact unrelated source bytes',()=>{
    const input='---\ntitle: Private\n---\nFirst title\n===\n\nSome **topic**\n---\n\n A paragraph.  \n\n---\n\n\tcode\n-----\n\n'
    const result=generateContents(input)
    expect(result.startsWith('---\ntitle: Private\n---\nFirst title\n===\n\n'+start)).toBe(true)
    expect(block(result)).toContain('[Some topic](#some-topic)')
    expect(block(result)).not.toContain('paragraph')
    expect(block(result)).not.toContain('code')
    const prefix=input.slice(0,input.indexOf('===')+3)
    expect(result).toBe(prefix+'\n\n'+block(result)+'\n'+input.slice(prefix.length))
    expect(generateContents(result)).toBe(result)
  })
  it('reserves explicit anchors first and leaves ordinary titles reachable',()=>{
    const text='# Doc\n## Section\n## Destination {#section}\n## Destination {section}\n## Custom {two words}\n## \x60{id}\x60\n## Disabled \\{literal}\n'
    const toc=block(generateContents(text))
    expect(toc).toContain('[Section](#section-1)')
    expect(toc).toContain('[Destination](#section)')
    expect(toc).toContain('[Destination](#destination-1)')
    expect(toc).toContain('[Custom](#two%20words)')
    expect(toc).toContain('[{id}](#id)')
    expect(toc).toContain('[Disabled {literal}](#disabled-literal)')
    expect(generateContents(generateContents(text))).toBe(generateContents(text))
  })
  it('reserves an untitled heading explicit ID without adding an empty TOC entry',()=>{
    const toc=block(generateContents('# Doc\n## {x}\n## X'))
    expect(toc).toContain('[X](#x-1)')
    expect(toc).not.toContain('[](')
    expect(()=>generateContents('## {x}')).toThrow()
  })
  it('keeps dangling/duplicate markers fail-closed',()=>{
    expect(()=>generateContents('# Doc\n'+end)).toThrow()
    expect(()=>generateContents('# Doc\n'+start)).toThrow()
    expect(()=>generateContents('# Doc\n'+start+'\n'+start+'\n'+end)).toThrow()
  })
})
