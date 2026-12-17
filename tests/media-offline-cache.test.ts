import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import sharp from 'sharp'
import { loadConfig } from '../src/config.js'
import { Diagrams, inspectImage } from '../src/media.js'

describe('PlantUML 本地缓存与队列', () => {
  test('同源任务合并，损坏缓存替换，随后离线命中', async () => {
    const state = await mkdtemp(path.join(tmpdir(), 'localmd-uml-cache-'))
    try {
      const cfg = loadConfig('localmd.example.yaml')
      cfg.storage.stateDir = state
      const diagrams = new Diagrams(cfg)
      const source = '@startuml\nA -> B : 测试\n@enduml'
      const hash = (input: Buffer | string) => createHash('sha256').update(input).digest('hex')
      const cache = path.join(state, 'cache', 'plantuml')
      const key = hash(JSON.stringify([hash(await readFile(cfg.plantuml.jar)), cfg.plantuml.dot, cfg.plantuml.java, source]))
      const target = path.join(cache, key + '.png')
      await mkdir(cache, { recursive: true })
      await writeFile(target, '故障缓存')
      const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#bbddff' } }).png().toBuffer()
      const invoke = vi.spyOn(diagrams as unknown as { invoke(source: string): Promise<Buffer> }, 'invoke')
      invoke.mockResolvedValue(png)
      const rendered = await Promise.all(Array.from({ length: 6 }, () => diagrams.render(source)))
      expect(invoke).toHaveBeenCalledTimes(1)
      for (const output of rendered) expect(output).toEqual(rendered[0])
      expect(await inspectImage(await readFile(target))).toBe('png')
      expect(await readdir(cache)).toEqual([key + '.png'])
      expect(await diagrams.render(source)).toEqual(rendered[0])
      expect(invoke).toHaveBeenCalledTimes(1)
    } finally {
      await rm(state, { recursive: true, force: true, maxRetries: 3 })
    }
  }, 15000)

  test('不同图表最多并行两个，任务失败后队列仍释放', async () => {
    const state = await mkdtemp(path.join(tmpdir(), 'localmd-uml-queue-'))
    try {
      const cfg = loadConfig('localmd.example.yaml')
      cfg.storage.stateDir = state
      const diagrams = new Diagrams(cfg)
      const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#bbddff' } }).png().toBuffer()
      let active = 0
      let peak = 0
      const release: Array<() => void> = []
      const invoke = vi.spyOn(diagrams as unknown as { invoke(source: string): Promise<Buffer> }, 'invoke')
      invoke.mockImplementation(async source => {
        active++
        peak = Math.max(peak, active)
        try {
          await new Promise<void>(resolve => release.push(resolve))
          if (source.includes('失败样本')) throw new Error('测试图表失败')
          return png
        } finally { active-- }
      })
      const jobs = ['失败样本', '第一张', '第二张', '第三张'].map(source => diagrams.render('A -> B : '+source))
      const finished = Promise.allSettled(jobs)
      for (let i = 0; i < 4; i++) {
        await vi.waitFor(() => expect(release.length).toBeGreaterThan(0))
        release.shift()!()
      }
      expect((await finished).map(result => result.status)).toEqual(['rejected', 'fulfilled', 'fulfilled', 'fulfilled'])
      expect(peak).toBe(2)
      expect(invoke).toHaveBeenCalledTimes(4)
    } finally {
      await rm(state, { recursive: true, force: true, maxRetries: 3 })
    }
  }, 15000)

})
