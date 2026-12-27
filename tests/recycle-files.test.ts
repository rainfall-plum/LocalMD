import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, expect } from 'vitest'
import { createRecycleFiles, transferRecycleFile } from '../src/storage/recycle'

// Exact native byte equality. A mismatch still reports length or the first
// differing byte; no large Buffer becomes a JS deep-object comparison.
function expectExactBytes(actual: Buffer, expected: Buffer) {
  // Compute diagnostic hashes and indices only on failure; do not print the
  // document's bytes. The acceptance condition is exactly native equality.
  const hashes=()=>'; actual SHA256 '+createHash('sha256').update(actual).digest('hex')+', expected SHA256 '+createHash('sha256').update(expected).digest('hex')
  if(actual.length!==expected.length)throw Error('byte length mismatch: actual '+actual.length+', expected '+expected.length+hashes())
  if(!actual.equals(expected)){
    const positions:number[]=[]
    for(let i=0;i<actual.length&&positions.length<3;i++)if(actual[i]!==expected[i])positions.push(i)
    throw Error('byte mismatch at indices '+positions.join(',')+' / '+expected.length+hashes())
  }
}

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
    expectExactBytes(await readFile(source),body)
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
    expectExactBytes(await readFile(source),body)
    await expect(lstat(replica)).rejects.toMatchObject({code:'ENOENT'})
  }finally{await rm(tmp,{recursive:true,force:true,maxRetries:3})}
})

test('exact recycle byte check rejects a same-length single-byte difference',()=>{
  const expected=Buffer.alloc(264000,0x61),different=Buffer.from(expected)
  different[different.length-1]=0x62
  expect(different.length).toBe(expected.length)
  expect(()=>expectExactBytes(Buffer.from(expected),expected)).not.toThrow()
  expect(()=>expectExactBytes(different,expected)).toThrow(/byte mismatch at indices 263999 \/ 264000; actual SHA256/)
  expect(()=>expectExactBytes(Buffer.alloc(expected.length,0x62),expected)).toThrow(/byte mismatch at indices 0,1,2 \/ 264000; actual SHA256/)
  expect(()=>expectExactBytes(different.subarray(0,-1),expected)).toThrow('byte length mismatch: actual 263999, expected 264000')
  expect(()=>expectExactBytes(Buffer.alloc(0),Buffer.alloc(0))).not.toThrow()
  expect(()=>expectExactBytes(Buffer.alloc(0),expected)).toThrow('byte length mismatch: actual 0, expected 264000')
})
