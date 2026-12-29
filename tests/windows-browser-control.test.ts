import {EventEmitter} from 'node:events'
import {connect} from 'node:net'
import {describe,it,expect,vi} from 'vitest'
import {controlRequest,isLocalAuthorizationLink} from '../src/local-control'
vi.mock('node:net',()=>({connect:vi.fn()}))

describe('authorized launcher protocol',()=>{
  it('writes the chosen target to the owner control channel; failure is distinct from successful reuse',async()=>{
    const frames:string[]=[]
    for(const [command,reply,outcome] of [
      ['open-edge','ok 321\n',{kind:'ok',pid:321}],
      ['open-chrome','browser-unavailable\n',{kind:'browser-unavailable'}],
      ['open','ok 321\n',{kind:'ok',pid:321}]
    ] as const){
      const socket=Object.assign(new EventEmitter(),{destroy:vi.fn(),write:(frame:string)=>{
        frames.push(frame)
        queueMicrotask(()=>socket.emit('data',Buffer.from(reply)))
      }})
      vi.mocked(connect).mockImplementationOnce(((_pipe:string,connected:()=>void)=>{
        queueMicrotask(connected);return socket
      }) as never)
      expect(await controlRequest('synthetic-owner-pipe','test-key',command)).toEqual(outcome)
      expect(socket.destroy).toHaveBeenCalledOnce()
    }
    expect(frames).toEqual(['test-key open-edge2\n','test-key open-chrome2\n','test-key open2\n'])
  })
  it('requests a local launch link only through the explicit authorization command',async()=>{
    const link='http://127.0.0.1:17680/#'+'A'.repeat(43)
    const socket=Object.assign(new EventEmitter(),{destroy:vi.fn(),write:(frame:string)=>{
      expect(frame).toBe('test-key authorize2\n')
      queueMicrotask(()=>socket.emit('data',Buffer.from('ticket '+link+'\n')))
    }})
    vi.mocked(connect).mockImplementationOnce(((_pipe:string,connected:()=>void)=>{
      queueMicrotask(connected);return socket
    }) as never)
    expect(await controlRequest('synthetic-owner-pipe','test-key','authorize')).toEqual({kind:'ticket',url:link})
    expect(socket.destroy).toHaveBeenCalledOnce()
    expect(isLocalAuthorizationLink(link)).toBe(true)
    expect(isLocalAuthorizationLink('')).toBe(false)
    expect(isLocalAuthorizationLink('http://127.0.0.1:17680/')).toBe(false)
  })
})
