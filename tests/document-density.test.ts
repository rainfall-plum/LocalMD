import {describe,it,expect} from 'vitest'
import {defaultDocumentDensity,documentDensityOptions,isDocumentDensity,normalizeDocumentDensity} from '../shared/documentDensity'

describe('browser-only document typography options',()=>{
  it('keeps the existing layout by default and for invalid legacy values',()=>{
    expect(defaultDocumentDensity).toBe('default')
    for(const value of [undefined,null,'','notion-v0','unknown','true',true,0,{},[],['notion'],'Kai',' notion','draft ',new String('compact')]){
      expect(isDocumentDensity(value)).toBe(false)
      expect(normalizeDocumentDensity(value)).toBe('default')
    }
  })
  it('validates and normalizes every registered option',()=>{
    const ids=documentDensityOptions.map(option=>option.value)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(['default','notion','compact','docs','relaxed','book','draft','kai'])
    expect(documentDensityOptions.map(o=>o.label)).toEqual(['默认','Notion 风格','紧凑大纲','GitHub 文档','舒展阅读','宋体书页','等宽手稿','楷体随笔'])
    for(const option of documentDensityOptions){
      expect(option.label.trim()).not.toBe('')
      expect(isDocumentDensity(option.value)).toBe(true)
      expect(normalizeDocumentDensity(option.value)).toBe(option.value)
    }
  })
})
