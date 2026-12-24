import { afterEach, describe, expect, it, vi } from 'vitest'
import { readWritingPreferences } from '../web/navPrefs'
const prefix='localmd.ui.'
function storage(seed:Record<string,string>={},deniedReads:string[]=[],deniedWrites:string[]=[]){
  const values=new Map(Object.entries(seed)),read=new Set(deniedReads),write=new Set(deniedWrites)
  vi.stubGlobal('localStorage',{
    getItem(key:string){if(read.has(key))throw Error('controlled read denial');return values.get(key)??null},
    setItem(key:string,value:string){if(write.has(key))throw Error('controlled write denial');values.set(key,value)}
  })
  return {values,read,write}
}
afterEach(()=>{vi.unstubAllGlobals();vi.resetModules()})
describe('isolated browser preference faults',()=>{
  it('keeps a valid highlight setting when image alignment is broken or not an allowed enum',()=>{
    for(const raw of ['{broken','"diagonal"','true','null']){
      const {values}=storage({[prefix+'highlightLine']:'true',[prefix+'imageAlign']:raw})
      expect(readWritingPreferences()).toEqual({highlight:true,align:'left'})
      expect(values.get(prefix+'imageAlign')).toBe(raw)
    }
  })
  it('a denied highlight read does not swallow valid right image alignment',()=>{
    storage({[prefix+'highlightLine']:'true',[prefix+'imageAlign']:'"right"'},[prefix+'highlightLine'])
    expect(readWritingPreferences()).toEqual({highlight:false,align:'right'})
  })
  it('reads search auto and result mode independently, preserving the valid key',async()=>{
    storage({[prefix+'searchAsYouType']:'"false"',[prefix+'searchResultMode']:'"sv"'})
    const {readSearchPreferences}=await import('../web/searchPreferences')
    expect(readSearchPreferences()).toEqual({automatic:true,resultMode:'sv',failed:{automatic:false,resultMode:false}})
  })
  it('failed search writes persist only within the page and clear independently on success',async()=>{
    const a=prefix+'searchAsYouType',m=prefix+'searchResultMode'
    const {values,write}=storage({[a]:'true',[m]:'"wysiwyg"'},[],[a,m])
    const {readSearchPreferences,saveSearchPreference}=await import('../web/searchPreferences')
    expect(saveSearchPreference('searchAsYouType',false)).toEqual({automatic:true,resultMode:false})
    expect(saveSearchPreference('searchResultMode','ir')).toEqual({automatic:true,resultMode:true})
    expect(readSearchPreferences()).toEqual({automatic:false,resultMode:'ir',failed:{automatic:true,resultMode:true}})
    expect(values.get(a)).toBe('true');expect(values.get(m)).toBe('"wysiwyg"')
    write.delete(a);expect(saveSearchPreference('searchAsYouType',false)).toEqual({automatic:false,resultMode:true})
    expect(values.get(a)).toBe('false');expect(readSearchPreferences().resultMode).toBe('ir')
    write.delete(m);expect(saveSearchPreference('searchResultMode','ir')).toEqual({automatic:false,resultMode:false})
    expect(values.get(m)).toBe('"ir"')
  })
  it('a new page module reads only previously persisted values after a failed write',async()=>{
    const a=prefix+'searchAsYouType',m=prefix+'searchResultMode'
    storage({[a]:'true',[m]:'"wysiwyg"'},[],[a,m])
    const first=await import('../web/searchPreferences')
    first.saveSearchPreference('searchAsYouType',false);first.saveSearchPreference('searchResultMode','sv')
    expect(first.readSearchPreferences().automatic).toBe(false)
    vi.resetModules()
    const reloaded=await import('../web/searchPreferences')
    expect(reloaded.readSearchPreferences()).toEqual({automatic:true,resultMode:'wysiwyg',failed:{automatic:false,resultMode:false}})
  })
})
