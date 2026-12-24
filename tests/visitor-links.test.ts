import { describe, expect, it } from 'vitest'
import { resolveSharedLink } from '../web/visitor-links'
import type { SharedEntry } from '../web/visitor-data'
const row = (id: string, rootId: string, path: string): SharedEntry => ({id,rootId,path,title:path})
const source = row('a','one','chapter/Start.md')
const target = row('b','one','joint/目标.md')
const sibling = row('c','two','joint/目标.md')
const same = row('d','one','chapter/Local.md')
const docs = [source, target, sibling, same]
describe('relative links in the published guest catalog',()=>{
  it('uses the current root, exact path, percent encoding and heading fragment',()=>{
    expect(resolveSharedLink(source,'../joint/%E7%9B%AE%E6%A0%87.md#%E5%BD%92%E6%A1%A3',docs)).toEqual({entry:target,anchor:'#%E5%BD%92%E6%A1%A3'})
    expect(resolveSharedLink(source,'./Local.md',docs)?.entry).toEqual(same)
    expect(resolveSharedLink(source,'Start.md#chapter',docs)).toEqual({entry:source,anchor:'#chapter'})
  })
  it('never substitutes a same-name document in a different root or absent private path',()=>{
    expect(resolveSharedLink(source,'../joint/目标.md',[source,sibling])).toBeUndefined()
    expect(resolveSharedLink(source,'../joint/Private.md',docs)).toBeUndefined()
    expect(resolveSharedLink(source,'../joint/Missing.md',docs)).toBeUndefined()
  })
  it('rejects malformed or non-document references and leaving the root',()=>{
    for(const href of ['../joint/%E7.md','../../joint/目标.md','/joint/目标.md','https://example.com/joint/目标.md','../joint/目标.png','../joint/目标.md?x=1'])
      expect(resolveSharedLink(source,href,docs)).toBeUndefined()
  })
})
