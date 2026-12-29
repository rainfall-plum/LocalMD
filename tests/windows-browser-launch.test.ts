import {describe,it,expect,vi} from 'vitest'
import {browserExecutable,browserTarget,launchAuthorizedBrowser} from '../src/windows-browser-launch'
import {EventEmitter} from 'node:events'
import {spawn} from 'node:child_process'

vi.mock('node:child_process',()=>({spawn:vi.fn()}))
const env={SystemRoot:'C:\\Windows','ProgramFiles(x86)':'C:\\Program Files (x86)',ProgramFiles:'C:\\Program Files'}
describe('official Windows launcher browser selection',()=>{
  it('uses the default normally; the new batch can choose Edge without changing an existing startup script',()=>{
    expect(browserTarget([], '')).toBe('default')
    expect(browserTarget([], 'edge')).toBe('edge')
    expect(browserTarget([], 'manual')).toBe('manual')
    expect(browserTarget(['--browser=manual'], 'edge')).toBe('manual')
    expect(browserTarget(['--browser=chrome'], 'edge')).toBe('chrome')
    expect(browserTarget(['--browser=default'], 'edge')).toBe('default')
  })
  it('accepts only the supported browser names',()=>{
    for(const args of [['--browser=custom'],['--browser='],['--browser=edge','--browser=chrome']])
      expect(()=>browserTarget(args,'')).toThrow('浏览器选项无效')
  })
  it('resolves the exact executable from installed Program Files directories, never from the working directory',()=>{
    const edge='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    const chrome='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    expect(browserExecutable('default',env,()=>false)).toBe('C:\\Windows\\explorer.exe')
    expect(browserExecutable('edge',env,p=>p===edge)).toBe(edge)
    expect(browserExecutable('chrome',env,p=>p===chrome)).toBe(chrome)
    expect(()=>browserExecutable('edge',{ProgramFiles:'relative'},()=>true)).toThrow('未找到')
  })
  it('does not open the default browser on missing Edge, or mint an unused ticket',async()=>{
    const ticket=vi.fn()
    vi.stubEnv('ProgramFiles','')
    vi.stubEnv('ProgramFiles(x86)','')
    vi.stubEnv('ProgramW6432','')
    try{await expect(launchAuthorizedBrowser('edge',ticket)).rejects.toThrow('未找到');expect(ticket).not.toHaveBeenCalled();expect(spawn).not.toHaveBeenCalled()}
    finally{vi.unstubAllEnvs()}
  })
  it('launches the existing ticket as one argument without shell or output, acknowledging only on spawn',async()=>{
    vi.stubEnv('SystemRoot',env.SystemRoot)
    const child=Object.assign(new EventEmitter(),{unref:vi.fn()})
    vi.mocked(spawn).mockReturnValueOnce(child as never)
    try{
      const sentinel='http://127.0.0.1:1234/#synthetic'
      const result=launchAuthorizedBrowser('default',()=>sentinel)
      expect(spawn).toHaveBeenCalledWith('C:\\Windows\\explorer.exe',[sentinel],expect.objectContaining({shell:false,stdio:'ignore'}))
      child.emit('spawn')
      await result
      expect(child.unref).toHaveBeenCalledOnce()
    }finally{vi.unstubAllEnvs()}
  })
})
