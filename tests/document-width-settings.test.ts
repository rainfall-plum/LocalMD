import {describe,expect,it} from 'vitest'
import {actualColumnPercent,documentColumnLimit,isContentWidthMetrics,isDocumentWidthPercent,isWidthPreviewTransparency,recommendedColumnPercent} from '../shared/documentWidth'
const metrics={pane:1440,column:960,mode:'wysiwyg',reading:false} as const
describe('owner presentation preferences',()=>{
  it('accepts the recommended sentinel and bounded integral percentages only',()=>{
    for(const x of [null,40,73,100])expect(isDocumentWidthPercent(x)).toBe(true)
    for(const x of [undefined,39,101,73.5,'73',{},NaN,Infinity,-1])expect(isDocumentWidthPercent(x)).toBe(false)
    expect(documentColumnLimit(null)).toBeUndefined()
    expect(documentColumnLimit('73%')).toBeUndefined()
    expect(documentColumnLimit(73)).toBe('max(320px, 73%)')
  })
  it('keeps transparency independent and accepts only 0 to 65 percent',()=>{
    for(const x of [0,35,65,66,94,95])expect(isWidthPreviewTransparency(x)).toBe(true)
    for(const x of [null,undefined,-1,96,100,35.5,'35',{},NaN])expect(isWidthPreviewTransparency(x)).toBe(false)
  })
  it('reports effective rendered pane ratio, not desktop viewport ratio',()=>{
    expect(actualColumnPercent(metrics)).toBe(67)
    expect(recommendedColumnPercent({...metrics,pane:1920,column:1800})).toBe(50)
    expect(recommendedColumnPercent({...metrics,pane:410,column:374})).toBe(91)
    expect(isContentWidthMetrics(metrics)).toBe(true)
    for(const x of [null,{}, {...metrics,pane:0}, {...metrics,column:1441}, {...metrics,column:NaN}, {...metrics,mode:'raw'}, {...metrics,reading:0}])expect(isContentWidthMetrics(x)).toBe(false)
  })
})
