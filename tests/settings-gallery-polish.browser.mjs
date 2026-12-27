// After npm run build: node tests/settings-gallery-polish.browser.mjs [screenshot-directory]
// The service, browser profiles, notes, picture and storage are disposable fixtures.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'

const out = process.argv[2]
const dir = await mkdtemp(path.join(tmpdir(), 'localmd-settings-gallery-'))
const notes = path.join(dir, 'notes')
const file = path.join(notes, '图片与设置.md')
const src = '# 图片与设置\n\n![第一张](first.png)\n\n![第二张](second.png)\n\n![待补齐](missing.png)\n'
let service, browser
try {
  await mkdir(notes)
  await writeFile(file, src)
  for (const [name, background] of [['first', '#678795'], ['second', '#a3ab91']]) {
    await sharp({ create: { width: 460, height: 220, channels: 3, background } }).png().toFile(path.join(notes, name + '.png'))
  }
  const reserve = net.createServer()
  await new Promise((resolve, reject) => reserve.once('error', reject).listen(0, '127.0.0.1', resolve))
  const config = loadConfig('localmd.example.yaml')
  config.server.port = reserve.address().port
  await new Promise(resolve => reserve.close(resolve))
  config.roots = [{ id: 'notes', path: notes, access: 'edit' }]
  Object.assign(config.storage, { stateDir: path.join(dir, 'state'), imageDir: path.join(dir, 'images') })
  config.plantuml.enabled = false
  service = await createServer(config)
  await service.app.listen({ port: config.server.port, host: '127.0.0.1' })
  browser = await chromium.launch({
    ...(process.env.LOCALMD_BROWSER_EXECUTABLE ? { executablePath: process.env.LOCALMD_BROWSER_EXECUTABLE } : { channel: 'chrome' }),
    headless: true
  })
  if (out) await mkdir(out, { recursive: true })
  for (const [width, height, colorScheme] of [[1440, 900, 'light'], [390, 844, 'dark'], [320, 360, 'light']]) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const dialog = page.getByRole('dialog')
    const capture = async name => { if (out) await page.screenshot({ path: path.join(out, width + '-' + name + '.png') }) }
    const menu = async name => {
      await page.getByRole('button', { name: '更多', exact: true }).click()
      await page.getByRole('menuitem', { name, exact: true }).click()
    }
    try {
      await page.goto(service.ticket())
      await page.locator('.breadcrumb [aria-current=page]').getByText('图片与设置.md', { exact: true }).waitFor()
      const settings = page.getByRole('button', { name: '设置', exact: true })
      if (await settings.isVisible()) await settings.click()
      else await menu('设置')
      await dialog.getByRole('heading', { name: '设置',exact:true }).waitFor()
      assert.equal(await dialog.getByRole('tab').count(),7,'all seven settings categories are available')
      assert.equal(await dialog.getByRole('textbox').count(),0,'settings no longer duplicates a search box')
      assert.equal(await dialog.locator('select').count(),0)
      const theme = dialog.getByRole('radiogroup', { name: '主题', exact: true })
      const follow = theme.getByRole('radio', { name: '跟随系统', exact: true })
      const light = theme.getByRole('radio', { name: '浅色', exact: true })
      assert.equal(await follow.isChecked(),true,'fresh browser follows the system theme')
      const address = dialog.getByRole('radiogroup', { name: '浏览器地址', exact: true })
      const byDocument = address.getByRole('radio', { name: '文档链接', exact: true })
      const byWorkspace = address.getByRole('radio', { name: '工作区首页', exact: true })
      const heightBefore = (await dialog.boundingBox()).height
      await byWorkspace.click()
      assert.equal(await byWorkspace.isChecked(),true)
      assert.ok(await dialog.getByRole('button',{name:'使用配置默认值',exact:true}).isVisible())
      assert.ok(Math.abs((await dialog.boundingBox()).height-heightBefore)<.5,'address mode keeps the dialog height')
      await dialog.getByRole('button',{name:'使用配置默认值',exact:true}).click()
      assert.equal(await byDocument.isChecked(),true)
      assert.ok(Math.abs((await dialog.boundingBox()).height-heightBefore)<.5)
      await dialog.getByRole('tab',{name:'文档目录',exact:true}).click()
      await dialog.getByRole('tabpanel',{name:'文档目录',exact:true}).waitFor()
      assert.equal(await dialog.locator('.settings-policy :is(button:not(.path-copy-button),input,select)').count(),0,'server policy is read-only')
      await dialog.getByRole('tab',{name:'编辑区宽度',exact:true}).click()
      await dialog.getByRole('heading',{name:'设置',exact:true}).waitFor()
      const toggle = dialog.getByRole('switch', { name: '全宽显示' })
      const track = toggle.locator('.settings-switch-track')
      // Measure the rendered knob, not the CSSOM spelling of flex-end (Chrome also returns flow-end).
      const knobWitness=[]
      const knobPosition = async () => {
        await track.scrollIntoViewIfNeeded()
        const layer=()=>track.evaluate(e=>{
          const s=getComputedStyle(e),p=getComputedStyle(e,'::before'),d=e.closest('dialog'),r=e.getBoundingClientRect()
          const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)
          const ancestors=[];for(let n=e;n;n=n.parentElement)if(n!==d)ancestors.push(Number(getComputedStyle(n).opacity))
          return {rect:[r.left,r.top,r.width,r.height],hit:!!hit&&e.closest('[role=switch]').contains(hit),alpha:Number(getComputedStyle(d).opacity),ancestors,
            knob:p.backgroundColor,plate:s.backgroundColor,preview:d.hasAttribute('data-width-preview')}
        })
        const before=await layer()
        assert(before.preview&&before.hit&&before.ancestors.every(x=>x===1),'real visible switch inside singly composited width preview')
        assert.ok(Math.abs(before.alpha-.65)<.001,'fresh default width preview group opacity is 65%')
        const [x,y,w,h]=before.rect
        const clip={x:Math.floor(x),y:Math.floor(y),width:Math.ceil(x+w)-Math.floor(x),height:Math.ceil(y+h)-Math.floor(y)}
        const screenshot={clip,animations:'disabled',scale:'css'}
        // Capture the real UI BEFORE adding inspection-only swatches under
        // the native dialog top layer. Like document-width-settings' group
        // composite probe, this only touches a disposable page body, never
        // the Markdown/editor DOM, dialog controls or saved preferences.
        const painted=await page.screenshot(screenshot)
        const sample=async color=>{
          await page.evaluate(c=>{
            let e=document.querySelector('[data-picker-knob-alpha-probe]')
            if(!e){e=document.createElement('div');e.dataset.pickerKnobAlphaProbe='';Object.assign(e.style,{position:'fixed',inset:'0',zIndex:'2147483646',pointerEvents:'none',forcedColorAdjust:'none'});document.body.append(e)}
            e.style.background=c
          },color)
          await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
          return page.screenshot(screenshot)
        }
        let black,white
        try{black=await sample('#000000');white=await sample('#ffffff')}
        finally{await page.evaluate(()=>document.querySelector('[data-picker-knob-alpha-probe]')?.remove())}
        assert.deepEqual(await layer(),before,'swatch inspection left real switch geometry/colors/opacity unchanged')
        const decode=buf=>sharp(buf).removeAlpha().raw().toBuffer({resolveWithObject:true})
        const [live,dark,light]=await Promise.all([decode(painted),decode(black),decode(white)])
        const {info}=live
        for(const img of [dark,light])assert.deepEqual([img.info.width,img.info.height,img.info.channels],[info.width,info.height,info.channels])
        assert.equal(info.channels,3)
        const rgb=s=>{const m=/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(s);assert(m,'opaque CSS paint '+s);return m.slice(1).map(Number)}
        const knob=rgb(before.knob),plate=rgb(before.plate),alpha=before.alpha,tol=12
        const blend=(c,b)=>c.map(v=>Math.round(v*alpha+b*(1-alpha)))
        const distance=(a,b)=>Math.max(...a.map((v,i)=>Math.abs(v-b[i])))
        const luminance=c=>c.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((n,x,i)=>n+x*[.2126,.7152,.0722][i],0)
        const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}
        const center=[],knobHits=[],plateHits=[]
        const k0=blend(knob,0),k1=blend(knob,255),p0=blend(plate,0),p1=blend(plate,255)
        for(let x=2;x<info.width-2;++x){
          const at=(Math.floor(info.height/2)*info.width+x)*info.channels
          const pixel=img=>Array.from(img.data.subarray(at,at+3)),actual=pixel(live),lo=pixel(dark),hi=pixel(light)
          const signed=hi.map((v,i)=>v-lo[i]),properAlpha=signed.every(v=>Math.abs(v-255*(1-alpha))<=5)
          center.push({x,actual,black:lo,white:hi,signed})
          // The same original 12-channel tolerance, plus both distinct
          // backgrounds and the actual signed alpha-difference proof.
          if(properAlpha&&distance(lo,k0)<=tol&&distance(hi,k1)<=tol&&distance(lo,p0)>2*tol&&distance(hi,p1)>2*tol)knobHits.push(x)
          if(properAlpha&&distance(lo,p0)<=tol&&distance(hi,p1)<=tol&&distance(lo,k0)>2*tol&&distance(hi,k1)>2*tol)plateHits.push(x)
        }
        const actualPlate=[0,1,2].map(i=>{const a=center.filter(p=>plateHits.includes(p.x)).map(p=>p.actual[i]).sort((a,b)=>a-b);return a[Math.floor(a.length/2)]})
        // The actual default-screen screenshot itself must ALSO show
        // distinct core knob pixels against its measured plate pixels.
        const hits=center.filter(p=>knobHits.includes(p.x)&&distance(p.actual,actualPlate)>2*tol).map(p=>p.x)
        const longest=xs=>xs.reduce((s,v,i)=>{const n=i&&v===xs[i-1]+1?s.current+1:1;return {current:n,max:Math.max(s.max,n)}},{current:0,max:0}).max
        const contrasts=center.filter(p=>hits.includes(p.x)).map(p=>contrast(p.actual,actualPlate))
        const record={before,info,knobHits,plateHits,hits,actualPlate,minActualContrast:contrasts.length?Math.min(...contrasts):null,center}
        knobWitness.push(record)
        if(out){
          const base=path.join(out,width+'-knob-'+knobWitness.length)
          await writeFile(base+'-actual.png',painted);await writeFile(base+'-black.png',black);await writeFile(base+'-white.png',white)
          await writeFile(path.join(out,width+'-knob-swatch-evidence.json'),JSON.stringify(knobWitness,null,2))
        }
        assert.ok(longest(hits)>=5&&longest(plateHits)>=5,'actual knob and plate each require a contiguous, visibly distinct painted stripe: '+JSON.stringify(record))
        return (hits[0]+hits[hits.length-1]+1)/(2*info.width)
      }
      const off = await knobPosition()
      assert.ok(off < 0.45, 'off knob on left: '+off)
      assert.equal(await toggle.innerText(), '')
      await toggle.focus()
      await page.keyboard.press('Space')
      await page.frameLocator('iframe').locator('html[data-width="full"]').waitFor({ state: 'attached' })
      assert.equal(await toggle.getAttribute('aria-checked'), 'true')
      await page.waitForTimeout(150)
      const on = await knobPosition()
      assert.ok(on > 0.55 && on-off > 0.22, 'on knob moves right: '+off+' → '+on)
      assert.ok((await toggle.boundingBox()).height >= (width < 570 ? 44 : 36))
      await capture('settings-switch')
      await page.emulateMedia({ forcedColors: 'active' })
      assert.equal(await track.evaluate(e => getComputedStyle(e).forcedColorAdjust), 'none')
      await page.keyboard.press('Space')
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
      const category=dialog.getByRole('tab',{name:'外观',exact:true})
      await dialog.getByRole('tab',{name:'编辑区宽度',exact:true}).focus()
      await page.keyboard.press(width<=640?'ArrowLeft':'ArrowUp')
      assert.equal(await category.getAttribute('aria-selected'),'true')
      const selected=await category.evaluate(el=>{const s=getComputedStyle(el);return [el.matches(':focus-visible'),s.textDecorationLine,parseFloat(s.borderInlineStartWidth)]})
      assert.ok(selected[0]&&selected[1].includes('underline')&&selected[2]>=2,'forced-colors category focus and selection have non-color cues')
      await follow.focus()
      const focus = await follow.evaluate(el => {
        const style = getComputedStyle(el.parentElement)
        return [style.outlineStyle, style.outlineWidth, style.textDecorationLine]
      })
      assert.deepEqual(focus, ['solid', '2px', 'underline'], 'focus and checked indicator are both visible in forced colors')
      await follow.press('ArrowRight')
      assert.equal(await light.isChecked(), true)
      await light.press('ArrowLeft')
      assert.equal(await follow.isChecked(), true)
      await page.emulateMedia({ forcedColors: 'none' })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      await menu('文档图片')
      await dialog.getByRole('heading', { name: '文档图片' }).waitFor()
      await dialog.getByRole('button', { name: '预览 first.png' }).waitFor()
      await dialog.getByRole('button', { name: '预览 second.png' }).waitFor()
      await dialog.getByText('missing.png', { exact: true }).waitFor()
      const sizes = await dialog.locator('.gallery').evaluate(gallery => {
        const cards = [...gallery.querySelectorAll('article')]
        const rect = el => el.getBoundingClientRect()
        const unavailable = gallery.querySelector('.gallery-unavailable')
        const failure = unavailable.closest('article')
        return {
          availableHeight: rect(gallery.querySelector('.image-thumb')).height,
          unavailableHeight: rect(unavailable).height,
          captions: cards.map(card => rect(card.querySelector('.gallery-path')).top),
          gap: rect(gallery).right - Math.max(...cards.map(card => rect(card).right)),
          failureFollowsName: rect(failure.querySelector('.bad')).top >= rect(failure.querySelector('.gallery-path')).bottom,
          noOverflow: gallery.scrollWidth <= gallery.clientWidth + 1
        }
      })
      assert.ok(sizes.failureFollowsName && sizes.noOverflow, JSON.stringify(sizes))
      if (width >= 651) {
        assert.ok(sizes.gap <= 1 && sizes.availableHeight === sizes.unavailableHeight, JSON.stringify(sizes))
        assert.ok(sizes.captions.every(y => Math.abs(y - sizes.captions[0]) <= 1), JSON.stringify(sizes))
      } else assert.equal(sizes.unavailableHeight, 0, 'narrow screens omit the decorative failure preview')
      await capture('mixed-gallery')
      assert.deepEqual(errors, [])
      console.log(width + ' ' + colorScheme + ' ' + JSON.stringify(sizes))
    } finally { await context.close() }
  }
  assert.equal(await readFile(file, 'utf8'), src, 'UI review does not write the source Markdown')
  console.log('Passed settings/gallery polish: 3 viewports; ' + browser.version())
} finally {
  await browser?.close()
  await service?.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 400 })
}
