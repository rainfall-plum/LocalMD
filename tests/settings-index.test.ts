import { expect, it } from 'vitest'
import { settingsCategories, preferenceLabels, policyLabels } from '../web/settingsIndex'

it('exposes six distinct owner categories in navigation order',()=>{
  expect(settingsCategories.map(({id,label})=>[id,label])).toEqual([
    ['appearance','外观'],['editor','编辑与保存'],['workspace','工作区'],
    ['documents','文档目录'],['storage','存储与维护'],['service','局域网与服务'],
  ])
  expect(new Set(settingsCategories.map(g=>g.id)).size).toBe(6)
})
it('preserves all five standard browser preferences and ten host policies exactly once',()=>{
  const pref=Array.from(settingsCategories,g=>Array.from<string>(g.preferences)).flat()
  const policy=Array.from(settingsCategories,g=>Array.from<string>(g.policies)).flat()
  expect(pref.slice().sort()).toEqual(Object.keys(preferenceLabels).sort())
  expect(policy.slice().sort()).toEqual(Object.keys(policyLabels).sort())
  expect(pref).toHaveLength(5)
  expect(policy).toHaveLength(10)
  expect(new Set([...pref,...policy]).size).toBe(15)
})
it('groups document roots, editing policies and LAN with their associated controls',()=>{
  const category=(id:string)=>settingsCategories.find(item=>item.id===id)!
  expect(category('editor').preferences).toContain('markdownConversion')
  expect(category('editor').policies).toContain('mode')
  expect(category('documents').policies).toEqual(['roots','scan','excludes'])
  expect(category('workspace').policies).toEqual([])
  expect(category('storage').policies).toEqual([])
  expect(settingsCategories.filter(g=>'hostControl' in g).map(g=>g.hostControl)).toEqual(['lanAccess'])
  expect(category('service').policies).toEqual(['access','config'])
})