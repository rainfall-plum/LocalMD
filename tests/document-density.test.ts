import {describe,it,expect} from 'vitest'
import {defaultDocumentDensity,documentDensityOptions,isDocumentDensity,normalizeDocumentDensity} from '../shared/documentDensity'

describe('browser-only document typography options',()=>{
  it('keeps the existing layout by default and for invalid legacy values',()=>{
    expect(defaultDocumentDensity).toBe('default')
    for(const value of [undefined,null,'','notion-v0','unknown','true',true,0,{},[],['notion']]){
      expect(isDocumentDensity(value)).toBe(false)
      expect(normalizeDocumentDensity(value)).toBe('default')
    }
  })
  it('validates and normalizes every registered option',()=>{
    const ids=documentDensityOptions.map(option=>option.value)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('default');expect(ids).toContain('notion')
    for(const option of documentDensityOptions){
      expect(option.label.trim()).not.toBe('')
      expect(isDocumentDensity(option.value)).toBe(true)
      expect(normalizeDocumentDensity(option.value)).toBe(option.value)
    }
  })
})
