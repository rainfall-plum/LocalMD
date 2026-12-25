import {describe,expect,test} from 'vitest'
import {imageTargets,replaceImage} from '../web/imageRefs'
import {hasPastedImageScale,withPastedImageScale,imageReadPath,renderedImageReadPath} from '../src/image-refs'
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
describe('display scale on one managed clipboard reference',()=>{
  const sha='6f'+'a'.repeat(62),other='3d'+'b'.repeat(62)
  const old='../images/6f/'+sha+'.png',next='../archived/3d/'+other+'.webp'
  const scaled=old+'#localmd-scale=85',newScaled=next+'#localmd-scale=85'
  test('only precise content-addressed references strip scale; encoded filename # and all other suffixes stay literal',()=>{
    expect(withPastedImageScale(old)).toBe(scaled)
    expect(withPastedImageScale(scaled)).toBe(scaled)
    expect(withPastedImageScale('localmd-asset:'+sha)).toBe('localmd-asset:'+sha+'#localmd-scale=85')
    expect(imageReadPath(scaled)).toBe(old)
    expect(renderedImageReadPath(scaled)).toBe(old)
    expect(imageReadPath('localmd-asset:'+sha+'#localmd-scale=85')).toBe('localmd-asset:'+sha)
    for(const value of [old+'#other',old+'#localmd-scale=850',old+'%23localmd-scale=85','file.png#localmd-scale=85',
       '../images/00/'+sha+'.png#localmd-scale=85','localmd-asset:abc#localmd-scale=85',
       'https://example.invalid/6f/'+sha+'.png#localmd-scale=85','/6f/'+sha+'.png#localmd-scale=85']){
      expect(hasPastedImageScale(value)).toBe(false)
      expect(imageReadPath(value)).toBe(value)
    }
  })
  test('old and scaled references remain separately editable, same physical image for request authorization',()=>{
    const source='![old]('+old+' "old title")\n\n![new]('+scaled+' "new title")\n'
    expect(imageTargets(source).map(t=>t.path)).toEqual([scaled,old])
    expect([...new Set(imageTargets(source).map(t=>imageReadPath(t.path)))]).toEqual([old])
    expect(replaceImage(source,scaled,next)).toBe(source.replace(scaled,newScaled))
    expect(replaceImage(source,old,next)).toBe(source.replace(old+' "old title"',next+' "old title"'))
  })
})
