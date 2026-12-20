import { describe, expect, it } from 'vitest'
import { distinctParentLabels } from '../web/navigationLabels'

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
