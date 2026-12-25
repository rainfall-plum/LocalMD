import {afterEach,expect,test,vi} from 'vitest'
import {ExplorerPresentation} from '../src/explorer-presentation.js'
afterEach(()=>vi.useRealTimers())
test('one-shot presentation confirmation is unguessable and bound to the original owner session',async()=>{
  const a=new ExplorerPresentation('one',Date.now()),b=new ExplorerPresentation('one',Date.now())
  const send=vi.fn()
  expect(a.answer('one','wrong',true)).toBe(false)
  a.request(send); b.request(()=>{})
  const {confirm}=await a.challenge
  expect(confirm).not.toBe((await b.challenge).confirm)
  expect(a.answer('two',confirm,true)).toBe(false);expect(a.answer('',confirm,true)).toBe(false)
  expect(a.answer('one','x'.repeat(confirm.length),true)).toBe(false)
  expect(send).not.toHaveBeenCalled()
  expect(a.answer('one',confirm,true)).toBe(true)
  expect(a.answer('one',confirm,true)).toBe(false)
  expect(send.mock.calls).toEqual([[true]])
})
test.each([-1,5001])('refuse stale or reversed clock at confirmation (%d ms)',async offset=>{
 vi.useFakeTimers();vi.setSystemTime(10000)
 const a=new ExplorerPresentation('one',Date.now()),send=vi.fn()
 a.request(send);const {confirm}=await a.challenge;vi.setSystemTime(10000+offset)
 expect(a.answer('one',confirm,true)).toBe(true);expect(send.mock.calls).toEqual([[false]])
})
test('a disappeared tab releases the short-lived helper within its bounded confirmation window',async()=>{
 vi.useFakeTimers();vi.setSystemTime(10000)
 const a=new ExplorerPresentation('one',Date.now()),send=vi.fn()
 a.request(send);const {confirm}=await a.challenge
 vi.advanceTimersByTime(701);expect(send.mock.calls).toEqual([[false]])
 expect(a.answer('one',confirm,true)).toBe(false)
})
test('a navigation, blur, click or user rejection cannot confirm; duplicate request cannot create a grant',async()=>{
 const a=new ExplorerPresentation('one',Date.now()),send=vi.fn(),duplicate=vi.fn()
 a.request(send);a.request(duplicate)
 expect(duplicate.mock.calls).toEqual([[false]])
 expect(a.answer('one',(await a.challenge).confirm,false)).toBe(true)
 expect(send.mock.calls).toEqual([[false]])
})
