import {describe, expect, it, beforeEach, afterEach} from 'vitest'
import {mkdtemp, cp, mkdir, readFile, writeFile, rm, readdir, access, symlink, realpath} from 'node:fs/promises'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {parse} from 'yaml'

const repo = process.cwd()
const source = path.join(repo, 'templates', 'zh-CN')
let base: string, fixture: string
const run = (...args: string[]) => spawnSync(process.execPath, [path.join(fixture, 'scripts', 'init.mjs'), ...args], {encoding:'utf8', cwd:base})
const notes = () => path.join(fixture, 'notes')
const dest = () => path.join(notes(), '文档模板')
const config = () => path.join(fixture, 'localmd.yaml')

describe('首次文库与可复制模板', () => {
  beforeEach(async () => {
    base = await mkdtemp(path.join(tmpdir(), 'localmd-init-'))
    fixture = path.join(base, '含空格的 项目')
    await mkdir(path.join(fixture,'scripts'), {recursive:true})
    await cp(path.join(repo,'scripts','init.mjs'), path.join(fixture,'scripts','init.mjs'))
    await cp(path.join(repo,'localmd.example.yaml'), path.join(fixture,'localmd.example.yaml'))
    await cp(source, path.join(fixture,'templates','zh-CN'), {recursive:true})
    await mkdir(path.join(fixture,'node_modules'))
    await cp(path.join(repo,'node_modules','yaml'), path.join(fixture,'node_modules','yaml'), {recursive:true})
  })
  afterEach(async () => {
    if (path.dirname(base) === tmpdir() && path.basename(base).startsWith('localmd-init-')) await rm(base, {recursive:true, force:true, maxRetries:2})
  })
  it('首次生成单一 notes 根和十一份原样模板，不创建欢迎文档、欢迎 skill 或 reference', async () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    expect(parse(await readFile(config(),'utf8')).roots).toEqual([{id:'notes',access:'edit',path:await realpath(notes())}])
    expect(await readdir(notes())).toEqual(['文档模板'])
    await expect(access(path.join(fixture,'reference'))).rejects.toThrow()
    const templates = (await readdir(source)).sort()
    expect(templates).toHaveLength(11)
    expect((await readdir(dest())).sort()).toEqual(templates)
    for (const name of templates) expect(await readFile(path.join(dest(),name))).toEqual(await readFile(path.join(source,name)))
  })
  it('已有配置与笔记字节不动；重启不还原删掉的模板；显式补齐也不覆盖同名笔记', async () => {
    expect(run().status).toBe(0)
    const name = (await readdir(source)).sort()[0], remove = (await readdir(source)).sort()[1]
    const personal = Buffer.from('\ufeff# 个人修改\r\n')
    const customConfig = '# 保留自定义设置与注释\r\nroots: []\r\n'
    await writeFile(config(), customConfig)
    await writeFile(path.join(dest(),name), personal)
    await writeFile(path.join(notes(),'欢迎使用.md'), personal)
    await rm(path.join(dest(),remove))
    expect(run().status).toBe(0)
    await expect(access(path.join(dest(),remove))).rejects.toThrow()
    expect(run('--templates').status).toBe(0)
    expect(await readFile(path.join(dest(),remove))).toEqual(await readFile(path.join(source,remove)))
    expect(await readFile(path.join(dest(),name))).toEqual(personal)
    expect(await readFile(path.join(notes(),'欢迎使用.md'))).toEqual(personal)
    expect(await readFile(config(),'utf8')).toBe(customConfig)
  })
  it.each(['notes','文档模板'])('拒绝将模板写进链接出去的 %s 目录', async component => {
    const outside = path.join(base,'外部目录')
    await mkdir(outside)
    if (component !== 'notes') await mkdir(notes())
    const link = component === 'notes' ? notes() : dest()
    await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    try {
      expect(run('--templates').status).toBe(1)
      expect(await readdir(outside)).toEqual([])
      await expect(access(config())).rejects.toThrow()
    } finally { await rm(link, {recursive:true}) }
  })
})
