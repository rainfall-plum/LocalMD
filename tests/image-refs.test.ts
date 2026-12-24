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

  test('nested and escaped alt text, punctuation in definitions, exact URL-only changes',()=>{
    const mark='localmd-asset:test', raw=String.raw
    const rows=['# gallery','',raw`![Plot [panel A]](plot\(2\).png "plot(2).png")`,raw`![Plot \[B\]][snap]`,'',raw`[snap]: plot\(2\).png 'keep this title'`,'',
      raw`\![literal](plot\(2\).png)`,raw`![A](plot\_1.png)`,'[ordinary link](plot(2).png)','tail']
    const body=rows.join('\r\n')
    expect(imageTargets(body).map(r=>r.path)).toEqual(['plot_1.png','plot(2).png','plot(2).png'])
    expect(replaceImage(body,'plot(2).png',mark)).toBe(rows.map((s,i)=>i===2||i===5?s.replace(raw`plot\(2\).png`,mark):s).join('\r\n'))
  })
  test('soft line breaks inside code ignore example images; literal tick, block boundary and neighbors survive',()=>{
    const before='![a](a.png)', after='![b](b.png)'
    const rows=[before+' \x60\x60example','![fake](never.png) \x60 text','still code\x60\x60 '+after,
      '', '\x60unmatched', '', '![c](c.png) \x60', '', '# \x60heading', '![d](d.png)\x60']
    const body=rows.join('\r\n')
    expect(imageTargets(body).map(r=>r.path)).toEqual(['d.png','c.png','b.png','a.png'])
    expect(replaceImage(body,'never.png','managed')).toBe(body)
  })
})
