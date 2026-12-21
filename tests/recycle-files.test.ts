import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, expect } from 'vitest'
import { createRecycleFiles, transferRecycleFile } from '../src/storage/recycle'

test('recycle copies exclusively and keeps original bytes when a move cannot finish',async()=>{
  const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-recycle-safety-'))
  try{
    const state=path.join(tmp,'state')
    await mkdir(state)
    const bin=createRecycleFiles(state)
    await bin.check(true)
    const source=path.join(tmp,'document.md'), target=bin.filename('fixture')
    const body=Buffer.from('\ufeff# 回收站跨盘\r\n'.repeat(12000))
    await writeFile(source,body)
    const guard=()=>lstat(source,{bigint:true})
    await writeFile(target,'keep existing target')
    await expect(transferRecycleFile(source,target,guard,()=>bin.check())).rejects.toMatchObject({code:'EEXIST'})
    expect(await readFile(source)).toEqual(body)
    expect(await readFile(target,'utf8')).toBe('keep existing target')
    const replica=bin.filename('second')
    let checked=0
    await expect(transferRecycleFile(source,replica,async()=>{
      if(++checked===2)await writeFile(source,'external update')
      return guard()
    },()=>bin.check())).rejects.toMatchObject({code:'CHANGED'})
    expect(await readFile(source,'utf8')).toBe('external update')
    await expect(lstat(replica)).rejects.toMatchObject({code:'ENOENT'})
    await writeFile(source,body)
    await transferRecycleFile(source,replica,guard,()=>bin.check())
    await expect(lstat(source)).rejects.toMatchObject({code:'ENOENT'})
    await transferRecycleFile(replica,source,()=>bin.stat('second'),async()=>{})
    expect(await readFile(source)).toEqual(body)
    await expect(lstat(replica)).rejects.toMatchObject({code:'ENOENT'})
  }finally{await rm(tmp,{recursive:true,force:true,maxRetries:3})}
})
