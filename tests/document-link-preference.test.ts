import { afterEach, expect, it, vi } from 'vitest'
import { documentLinkOverride, setDocumentLinksPreference, DOCUMENT_LINK_PREFERENCE_KEY } from '../web/documentLinkPreference'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { stringify } from 'yaml'
import { loadConfig } from '../src/config.js'

afterEach(()=>vi.unstubAllGlobals())
it('retains only explicit boolean overrides; reset follows server config again',()=>{
  const stored=new Map<string,string>()
  vi.stubGlobal('window',{localStorage:{getItem:(k:string)=>stored.get(k)??null,setItem:(k:string,v:string)=>stored.set(k,v),removeItem:(k:string)=>stored.delete(k)}})
  expect(documentLinkOverride()).toBeNull()
  stored.set(DOCUMENT_LINK_PREFERENCE_KEY,'garbage')
  expect(documentLinkOverride()).toBeNull()
  for(const value of [false,true]){
    expect(setDocumentLinksPreference(value)).toBe(true)
    expect(documentLinkOverride()).toBe(value)
  }
  expect(setDocumentLinksPreference(null)).toBe(true)
  expect(documentLinkOverride()).toBeNull()
  expect(stored.size).toBe(0)
})

it('applies a choice for this tab when browser storage is denied, without claiming persistence',()=>{
  vi.stubGlobal('window',{get localStorage(){throw Error('storage blocked')}})
  expect(setDocumentLinksPreference(false)).toBe(false)
  expect(documentLinkOverride()).toBe(false)
  expect(setDocumentLinksPreference(null)).toBe(false)
  expect(documentLinkOverride()).toBeNull()
  vi.stubGlobal('window',{localStorage:{removeItem(){}}})
  expect(setDocumentLinksPreference(null)).toBe(true)
})

it('uses document links for old YAML, respects either boolean, and never rewrites the input',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-link-setting-'))
  try {
    const file=path.join(dir,'localmd.yaml')
    for(const value of [undefined,false,true,'false'] as const){
      const yaml=stringify({roots:[{id:'notes',path:path.join(dir,'notes'),access:'read'}],
        storage:{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')},
        ...(value===undefined?{}:{ui:{documentLinks:value}})})
      await writeFile(file,yaml)
      if(value==='false') expect(()=>loadConfig(file)).toThrow(/ui\.documentLinks/)
      else expect(loadConfig(file).ui.documentLinks).toBe(value??true)
      expect(await readFile(file,'utf8')).toBe(yaml)
    }
  } finally {
    if(path.dirname(dir)===tmpdir()&&path.basename(dir).startsWith('LocalMD-link-setting-'))
      await rm(dir,{recursive:true,force:true,maxRetries:3})
  }
})
