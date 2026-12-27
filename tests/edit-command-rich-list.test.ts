import {describe,expect,it} from 'vitest'
import {COMMAND_OWNER_PRIORITY,COMMAND_PRIORITY,decisionConsumes,type CommandDecision} from '../editor/edit-command'

describe('explicit editor command outcomes',()=>{
 it.each<[CommandDecision,boolean]>([
  [{kind:'delegateNative'},false],
  [{kind:'noOp',owner:'list',reason:'no-preceding-item',consume:true},true],
  [{kind:'unsupported',owner:'list',reason:'different-list-parents',consume:false},false],
  [{kind:'unsupported',owner:'source',reason:'over-budget',consume:true},true],
  [{kind:'rejected',owner:'protection',reason:'stale-selection',consume:true},true],
  [{kind:'navigation',owner:'table',command:'table.nextCell',plan:{cell:1},consume:true},true],
  [{kind:'mutation',owner:'list',command:'list.indent',plan:{},consume:true},true]
 ])('consumes only when the old owner says so (%j)',(decision,expected)=>expect(decisionConsumes(decision)).toBe(expected))
 it('documents guard/specific/structure precedence without imposing code vs table ordering',()=>{
  const rank=(owner:keyof typeof COMMAND_OWNER_PRIORITY)=>COMMAND_PRIORITY[COMMAND_OWNER_PRIORITY[owner]]
  expect(rank('native-ui')).toBeGreaterThan(rank('protection'))
  expect(rank('protection')).toBeGreaterThan(rank('list'))
  expect(rank('code')).toBeGreaterThan(rank('list'))
  expect(rank('table')).toBe(rank('code'))
  expect(rank('list')).toBeGreaterThan(rank('native'))
 })
})
