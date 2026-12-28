import {describe,it,expect} from 'vitest'
import {authorLinkTarget,websiteAddress} from '../shared/websiteAddress'

describe('explicit website navigation and link-field shorthand',()=>{
  it('accepts only explicit HTTP(S) sites and www, never relative paths or credential-bearing URLs',()=>{
    for(const value of [undefined,'','file:///a','javascript:void(0)','//example.org','../A.md','#target','https://user@host','https://user:pw@host','https://example.org\\@other','https:///example.org','https://example.org/ a','data:text/plain,test'])expect(websiteAddress(value)).toBeUndefined()
    expect(websiteAddress('https://example.org/a?x=1&y=2#top')).toBe('https://example.org/a?x=1&y=2#top')
    expect(websiteAddress('www.example.org/path')).toBe('https://www.example.org/path')
  })
  it('distinguishes an authored heading anchor from a website, document or qualified target',()=>{
    for(const value of ['#topic','https://example.org/a#h','http://localhost:8080','other.md','dir/读我.md#段落','./asset','mailto:me@example.org'])expect(authorLinkTarget(value)).toBe(value)
    expect(authorLinkTarget(' overview ')).toBe('#overview')
    expect(authorLinkTarget('章节 一')).toBe('#章节%20一')
    expect(authorLinkTarget('www.example.org')).toBe('https://www.example.org')
  })
})
