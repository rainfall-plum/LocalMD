import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {spawn} from 'node:child_process'
import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest'
import {showBrowserAuthorization} from '../src/windows-browser-authorization'
vi.mock('node:child_process',()=>({spawn:vi.fn()}))
function childFixture(){
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough(),kill:vi.fn()})
  const send=vi.spyOn(child.stdin,'write')
  vi.mocked(spawn).mockReturnValueOnce(child as never)
  return {child,send}
}
const link=(letter:string)=>'http://127.0.0.1:17680/#'+letter.repeat(43)
const finish=()=>new Promise<void>(resolve=>setImmediate(resolve))
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv('SystemRoot','C:\\Windows')})
afterEach(()=>vi.unstubAllEnvs())
describe('manual authorization launcher',()=>{
  it('closing without clicking does not request a ticket or write to the child',async()=>{
    const {child,send}=childFixture()
    const getTicket=vi.fn(async()=>link('A'))
    const wait=showBrowserAuthorization(getTicket)
    expect(getTicket).not.toHaveBeenCalled()
    child.emit('close',0)
    await wait
    expect(send).not.toHaveBeenCalled()
  })
  it('one click requests one fresh link; only the private child stdin receives it',async()=>{
    const {child,send}=childFixture()
    const tickets=[link('B'),link('C')]
    const getTicket=vi.fn(async()=>tickets.shift()!)
    const wait=showBrowserAuthorization(getTicket)
    const [,argv,options]=vi.mocked(spawn).mock.calls.at(-1)!
    const script=Buffer.from((argv as string[]).at(-1)!,'base64').toString('utf16le')
    expect(options).toMatchObject({shell:false,stdio:['pipe','pipe','ignore']})
    expect(script).not.toContain(link('B'))
    expect(script).toContain("WriteLine('copy')")
    for(const letter of ['B','C']){
      child.stdout.write('copy\n')
      await finish()
      expect(send).toHaveBeenLastCalledWith(link(letter)+'\n')
    }
    expect(getTicket).toHaveBeenCalledTimes(2)
    child.emit('close',0);await wait
  })
  it('unavailable service produces a generic recoverable GUI response',async()=>{
    const {child,send}=childFixture()
    const getTicket=vi.fn().mockRejectedValueOnce(new Error('opaque failure')).mockResolvedValueOnce(link('D'))
    const wait=showBrowserAuthorization(getTicket)
    child.stdout.write('copy\n');await finish()
    expect(send).toHaveBeenLastCalledWith('unavailable\n')
    child.stdout.write('copy\n');await finish()
    expect(send).toHaveBeenLastCalledWith(link('D')+'\n')
    child.emit('close',0);await wait
  })
  it('closing a dialog during a pending request discards the late result',async()=>{
    const {child,send}=childFixture()
    let resolveLink!:(link:string)=>void
    const wait=showBrowserAuthorization(()=>new Promise(resolve=>{resolveLink=resolve}))
    child.stdout.write('copy\n')
    child.emit('close',0);await wait
    resolveLink(link('E'));await finish()
    expect(send).not.toHaveBeenCalled()
  })
  it('normal service shutdown closes its own dialog and stops issuing links',async()=>{
    const {child}=childFixture()
    const abort=new AbortController()
    const getTicket=vi.fn(async()=>link('F'))
    const wait=showBrowserAuthorization(getTicket,abort.signal)
    abort.abort();expect(child.kill).toHaveBeenCalledOnce()
    child.emit('close',null);await wait
    child.stdout.write('copy\n');await finish()
    expect(getTicket).not.toHaveBeenCalled()
  })
})
