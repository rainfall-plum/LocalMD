import {expect,it} from 'vitest'
import {compareVersions} from '../web/version-diff'

const rows=(s:string,n:number)=>(s+'\n').repeat(n)
it('preserves exact versions and always keeps whole common lines neutral',()=>{
  const cases=[['',''],['','A\n'],['\nA','B'],['prefix\n','prefix\nend'],['s\ns\nx\ns\n','s\nx\ns\n'],['a\nb','x\nb'],['xaa\nshared','aa\nshared'],['🙂\r\n A\r\n','🙂\r\nA\r\n'],['a\nB','a\nB\n'],['A\n\n','A\n'],['A🙂\nB','A🙃\nB']]
  for(const [old,next] of cases){
    const d=compareVersions(old,next)
    expect(d.parts.filter(x=>!x.added).map(x=>x.value).join('')).toBe(old)
    expect(d.parts.filter(x=>!x.removed).map(x=>x.value).join('')).toBe(next)
    expect(d.approximate).toBe(false)
  }
})
it('isolates a small edit in a large version and signals genuinely large changed regions',()=>{
  const prefix=rows('unchanged before',40000),suffix=rows('unchanged after',40000)
  const a=compareVersions(prefix+'before!\n'+suffix,prefix+'after!\n'+suffix)
  expect(a.approximate).toBe(false)
  expect(a.parts.map(x=>x.value)).toEqual([prefix,'before!\n','after!\n',suffix])
  const b=compareVersions('before\n'+rows('ab',180000)+'end\n','before\n'+rows('cd',180000)+'end\n')
  expect(b.approximate).toBe(true)
  expect(b.parts[0]).toEqual({value:'before\n',added:false,removed:false})
  expect(b.parts.at(-1)).toEqual({value:'end\n',added:false,removed:false})
})
