import { expect, it } from 'vitest'
import { settingsCategories, preferenceLabels, policyLabels } from '../web/settingsIndex'

it('exposes seven distinct owner categories in navigation order',()=>{
  expect(settingsCategories.map(({id,label})=>[id,label])).toEqual([
    ['appearance','外观'],['width','编辑区宽度'],['editor','编辑与保存'],['workspace','工作区'],
    ['documents','文档目录'],['storage','存储与维护'],['service','局域网与服务'],
  ])
  expect(new Set(settingsCategories.map(g=>g.id)).size).toBe(7)
})
it('exposes all sixteen browser/workspace preferences and ten host policies exactly once',()=>{
  const pref=Array.from(settingsCategories,g=>Array.from<string>(g.preferences)).flat()
  const policy=Array.from(settingsCategories,g=>Array.from<string>(g.policies)).flat()
  expect(pref.slice().sort()).toEqual(Object.keys(preferenceLabels).sort())
  expect(policy.slice().sort()).toEqual(Object.keys(policyLabels).sort())
  expect(pref).toHaveLength(16)
  expect(policy).toHaveLength(10)
  expect(new Set([...pref,...policy]).size).toBe(26)
})
it('groups document roots, editing policies and LAN with their associated controls',()=>{
  const category=(id:string)=>settingsCategories.find(item=>item.id===id)!
  expect(category('appearance').preferences).toEqual(['theme','documentDensity','documentLinks'])
  expect(category('width').preferences).toEqual(['width','documentWidthPercent','widthPreviewTransparency'])
  expect(category('editor').preferences).toEqual(['persistenceMode','saveTrigger','toolbar','blockEditing','autoContextPanel','selectionToolbar','nestedOrderedMarkers','showHeadingActions','markdownConversion'])
  expect(category('editor').policies).toContain('mode')
  expect(category('documents').policies).toEqual(['roots','scan','excludes'])
  expect(category('workspace').policies).toEqual([])
  expect(category('storage').policies).toEqual([])
  expect(settingsCategories.filter(g=>'hostControl' in g).map(g=>g.hostControl)).toEqual(['lanAccess'])
  expect(category('service').policies).toEqual(['access','config'])
})