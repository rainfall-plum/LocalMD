import { describe, expect, it } from 'vitest'
import { compactParentLabels, distinctParentLabels } from '../web/navigationLabels'

describe('same-name file context', () => {
  it('ignores a shared immediate parent and retains the next differentiating path', () => {
    const files=[
      { docId:'east',rootId:'笔记',path:'交接/东岸/终审/日报.md' },
      { docId:'west',rootId:'笔记',path:'交接/西岸/终审/日报.md' },
      { docId:'unique',rootId:'笔记',path:'交接/记录.md' },
    ]
    expect([...distinctParentLabels(files)]).toEqual([['east','东岸'],['west','西岸']])
  })

  it('includes enough ancestors to distinguish files that also share the first varying directory', () => {
    const files=[
      { docId:'quiet',rootId:'笔记',path:'一班/西岸/终审/日报.md' },
      { docId:'busy',rootId:'归档',path:'一班/西岸/终审/日报.md' },
      { docId:'last',rootId:'笔记',path:'二班/东岸/终审/日报.md' },
    ]
    expect([...distinctParentLabels(files)]).toEqual([
      ['quiet','笔记 / 一班 / 西岸'],['busy','归档 / 一班 / 西岸'],['last','东岸'],
    ])
  })

  it('does not call a root and a folder with the same name indistinguishable', () => {
    const files=[
      { docId:'plain',rootId:'笔记',path:'日报.md' },
      { docId:'nested',rootId:'笔记',path:'笔记/日报.md' },
    ]
    expect([...distinctParentLabels(files)]).toEqual([['plain','笔记'],['nested','笔记 / 笔记']])
  })
})


describe('flat-list file hints', () => {
  it('uses the distinguishing root across roots, not the long shared-looking directory', () => {
    const files=[
      {docId:'a',rootId:'项目甲资料',path:'年终财务/正式归档/复盘.md'},
      {docId:'b',rootId:'项目乙档案',path:'操作统计/二次校对/正式归档/复盘.md'},
      {docId:'c',rootId:'项目乙档案',path:'普通文件.md'},
    ]
    expect(Object.fromEntries(compactParentLabels(files))).toEqual({a:'项目甲资料',b:'项目乙档案'})
    expect(compactParentLabels([files[0]]).size).toBe(0)
  })

  it('keeps the first visible difference of long same-root names with a common tail', () => {
    const prefix='技术研发部长期归档合同',suffix='号历史审批归档目录'
    const files=['甲','乙','丙'].map(n=>({docId:n,rootId:'项目',path:prefix+n+suffix+'/最终目录/检查.md'}))
    const hints=compactParentLabels(files)
    for(const n of ['甲','乙','丙']) expect(hints.get(n)?.slice(0,3)).toBe('…同'+n)
  })
})

it('keeps four simultaneous same-name hints distinct across two long prefix clusters', () => {
  const files=['东区','西区'].flatMap(side=>['甲','乙'].map(mark=>({
    docId:side+mark,rootId:'项目',path:side+'技术研发部长期归档合同'+mark+'号历史审批归档目录/最终目录/检查.md',
  })))
  const hints=compactParentLabels(files)
  expect(new Set(hints.values()).size).toBe(4)
  expect(hints.get('东区甲')).toContain('东区')
  expect(hints.get('西区甲')).toContain('西区')
  expect(hints.get('东区乙')).toContain('乙')
})
