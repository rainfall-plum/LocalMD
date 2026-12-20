import {describe,expect,test} from 'vitest'
import {imageTargets,replaceImage} from '../web/imageRefs'
describe('gallery image destinations',()=>{
  test('nested and escaped parentheses; precise replacement offsets, repeated links and untouched code',()=>{
    const name='照片(归档(2)).png',managed='localmd-asset:example'
    const inline='!['+name+']('+name+' "引号里的 '+name+'")',angle='![alt](<'+name+'>)',escaped=String.raw`![alt](照片\(归档\(2\)\).png)`
    const rows=[inline,angle,escaped,'`'+inline+'`','    '+inline,'~~~md',inline,'~~~','[下载]('+name+')']
    const source=rows.join('\r\n')
    expect(imageTargets(source).map(m=>m.path)).toEqual([name,name,name])
    expect(replaceImage(source,name,managed)).toBe(['!['+name+']('+managed+' "引号里的 '+name+'")','![alt](<'+managed+'>)','![alt]('+managed+')',...rows.slice(3)].join('\r\n'))
  })
  test('space in angle target, definitions, unbalanced inline, and text after target',()=>{
    const source='![x](<含 空格.png> "title") ![y](a(b(c.png) ![z](b.png)\n![ref][key]\n[key]: /r.png\n'
    expect(imageTargets(source).map(m=>m.path)).toEqual(['/r.png','b.png','含 空格.png'])
  })
})
