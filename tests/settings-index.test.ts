import { expect, it } from 'vitest'
import { policyGroups, preferenceGroups } from '../web/settingsIndex'

const preferenceIds=preferenceGroups.flatMap(group=>group.items.map(item=>item.id))
const policyIds=policyGroups.flatMap(group=>group.items.map(item=>item.id))

it('lists every editable browser preference exactly once', () => {
  expect(preferenceIds).toEqual(['theme','width','documentLinks','toolbar','markdownConversion'])
  expect(new Set(preferenceIds).size).toBe(preferenceIds.length)
  expect(preferenceGroups.map(group=>group.label)).toEqual(['外观','编辑器'])
  expect(preferenceGroups.every(group=>group.items.every(item=>item.label.length>0))).toBe(true)
})

it('keeps every read-only server policy in the local view exactly once', () => {
  expect(policyIds).toEqual(['roots','scan','excludes','size','mode','original','draft','history','access','config'])
  expect(new Set(policyIds).size).toBe(policyIds.length)
  expect(policyGroups.map(group=>group.label)).toEqual(['文档','保存','服务'])
  expect(policyGroups.every(group=>group.items.every(item=>item.label.length>0))).toBe(true)
})

it('does not mix an editable preference into the read-only policy list', () => {
  const preferences=new Set<string>(preferenceIds)
  expect(policyIds.filter(id=>preferences.has(id))).toEqual([])
})
