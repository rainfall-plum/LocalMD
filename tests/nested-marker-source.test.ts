import {expect,it} from 'vitest'
import {inspectSourceList} from '../editor/source-list-indent'
import type {OlStyle} from '../editor/nested-markers'

const change=(s:string,label:string,out:boolean,style:OlStyle)=>{
  const pos=s.indexOf(label)+1
  const p=inspectSourceList(s,pos,pos,out,undefined,style).plan
  if(!p)throw Error('expected structural list command')
  const source=s.slice(0,p.from)+p.insert+s.slice(p.to)
  expect(source[p.start]).toBe(s[pos])
  return source
}
it('records each newly requested style in one valid Markdown child run, not in following siblings',()=>{
  for(const [style,id] of [['decimal','1'],['lower-alpha','a'],['lower-roman','i']] as const){
    const s='1. Parent\n2. Child\n3. Next',stamp='<!-- localmd:ol:'+id+' -->'
    expect(change(s,'Child',false,style)).toBe('1. Parent\n   1. Child'+stamp+'\n3. Next')
    const x=change(s,'Child',false,style)
    expect(change(x,'Next',false,style==='lower-alpha'?'lower-roman':'lower-alpha'))
      .toBe('1. Parent\n   1. Child'+stamp+'\n   3. Next') // preserve the author's explicit nonconsecutive marker
    expect(change(x,'Child',true,style)).toBe('1. Parent\n2. Child\n3. Next')
  }
})
it('keeps a retained child run independent when its first item moves to the grandparent',()=>{
  const text='1. Parent\n   1. One<!-- localmd:ol:a -->\n   2. Two\n   3. Three'
  const result=change(text,'One',true,'lower-roman')
  expect(result).toBe('1. Parent\n2. One\n\n   2. Two<!-- localmd:ol:a -->\n   3. Three')
})
it('does not reinterpret unrelated HTML or fenced list-looking text as generated annotations',()=>{
  for(const s of ['1. Top<!-- example -->\n2. Child','~~~md\n1. Parent\n2. Child\n~~~']){
    const n=s.indexOf('Child')
    expect(inspectSourceList(s,n,n,false,undefined,'lower-roman').plan).toBeFalsy()
  }
})
