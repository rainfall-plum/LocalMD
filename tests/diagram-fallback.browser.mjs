// Test the real editor with a missing PlantUML renderer, then with the local jar.
// Optional LOCALMD_PLANTUML_{JAVA,JAR,DOT} override paths for the test environment.
// Optional LOCALMD_DIAGRAM_EVIDENCE saves raw browser geometry and screenshots.
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import net from 'node:net'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'

const temp = await mkdtemp(path.join(tmpdir(),'LocalMD-diagram-fallback-'))
const evidence = process.env.LOCALMD_DIAGRAM_EVIDENCE
const fence = '```'
const mermaid = ['flowchart LR','  Alpha --> Beta','    Beta --> Gamma','  Gamma --> '+ 'LongIdentifier'.repeat(24)]
const plantuml = ['@startuml','Alice -> Bob: diagram','    QA_Alice -> QA_Bob: Ready','\' '+ 'LongComment'.repeat(24),'@enduml']
const puml=plantuml.map((line,i)=>i===1?'Alice -> Carol: alias':line)
const note = [
  '# Offline diagrams', 'Paragraph above.', [fence+'mermaid', ...mermaid, fence].join('\n'),
  [fence+'plantuml', ...plantuml, fence].join('\n'), [fence+'puml', ...puml, fence].join('\n'), '$$\n\\frac{a}{b}\n$$','Paragraph below.',
].join('\n\n')+'\n'
const modes = [
  ['wysiwyg', '所见即所得', '.vditor-wysiwyg > .vditor-reset'],
  ['ir', '即时渲染', '.vditor-ir > .vditor-reset'],
  ['sv', '分屏预览', '.vditor-preview > .vditor-reset'],
  ['reader', '阅读模式', '.vditor-preview > .vditor-reset'],
]
let browser, service
const observations = []
const loopbackPort = () => new Promise((resolve,reject)=>{
  const probe=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{
    const {port}=probe.address()
    probe.close(()=>resolve(port))
  })
})
async function layout(block, lines) {
  return block.evaluate((element,sourceLines)=>{
    if(!element.isConnected)return null
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const nodes=[]
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(!node.parentElement.closest('.diagram-error'))nodes.push(node)
    }
    const text=nodes.map(node=>node.data).join('')
    const boundaries=sourceLines.map(line=>{
      const needle=line.trimStart()
      for(const node of nodes){
        const offset=node.data.indexOf(needle)
        if(offset<0)continue
        const range=new Range()
        range.setStart(node,offset)
        range.setEnd(node,offset+needle.length)
        const rects=[...range.getClientRects()].filter(r=>r.width>0)
        if(!rects.length)continue
        // pre-wrap may hang collapsible spaces at a wrap boundary; measure
        // only glyphs to detect real overflow without counting that space.
        let contentRight=0
        for(let i=0;i<needle.length;i++){
          if(/\s/.test(needle[i]))continue
          range.setStart(node,offset+i);range.setEnd(node,offset+i+1)
          contentRight=Math.max(contentRight,range.getBoundingClientRect().right)
        }
        return {x:rects[0].x,y:rects[0].y,right:contentRight,rows:new Set(rects.map(r=>r.y)).size}
      }
      return null
    })
    const shortIndent='    QA_Alice'
    let indent
    for(const node of nodes){
      const i=node.data.indexOf('\n'+shortIndent)+1
      if(i===0)continue
      const range=new Range()
      const first=offset=>{range.setStart(node,i+offset);range.setEnd(node,i+offset+1);const {x,y}=range.getBoundingClientRect();return {x,y}}
      indent={space:first(0),token:first(4)}
      break
    }
    const style=getComputedStyle(element), box=element.getBoundingClientRect()
    const contentRight=box.right-parseFloat(style.paddingRight)
    return {text,boundaries,indent,contentRight,whiteSpace:style.whiteSpace,wrap:style.overflowWrap,
      pageWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}
  },lines)
}
try {
  if(evidence)await mkdir(evidence,{recursive:true})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?
    {executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
  for(const enabled of [false,true]){
    const name=enabled?'available':'missing', fixture=path.join(temp,name)
    const notes=path.join(fixture,'notes'), file=path.join(notes,'diagrams.md')
    await mkdir(notes,{recursive:true});await writeFile(file,note)
    const config=parse(await readFile(new URL('../localmd.example.yaml',import.meta.url),'utf8'))
    config.roots=[{id:'notes',path:notes,access:'edit'}]
    Object.assign(config.storage,{stateDir:path.join(fixture,'state'),imageDir:path.join(fixture,'images')})
    config.server.port=await loopbackPort()
    const resolveTool=(variable,value)=>path.resolve(process.env[variable]||value.replace(/%JAVA_HOME%/g,process.env.JAVA_HOME||'vendor/java').replace(/[\\/]/g,path.sep))
    Object.assign(config.plantuml,{
      java:resolveTool('LOCALMD_PLANTUML_JAVA',config.plantuml.java),
      dot:resolveTool('LOCALMD_PLANTUML_DOT',config.plantuml.dot),
      jar:enabled?resolveTool('LOCALMD_PLANTUML_JAR',config.plantuml.jar):path.join(fixture,'missing-plantuml.jar'),
    })
    service=await createServer(config)
    await service.app.listen({host:'127.0.0.1',port:config.server.port})
    for(const width of [1440,390,320]){
      const context=await browser.newContext({viewport:{width,height:width===320?350:900}})
      const errors=[], external=[]
      await context.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin,route=>{
        external.push(route.request().url());return route.abort()
      })
      const page=await context.newPage()
      page.on('pageerror',error=>errors.push(error.message))
      await page.goto(service.ticket())
      const frame=page.frameLocator('iframe.lmd-editor')
      // The most compressed case is the preview half of a 320px split.
      for(const [mode,label,selector] of (width===320?modes.filter(([mode])=>mode==='sv'):modes)){
        if(mode==='reader'){
          await page.getByRole('button',{name:'更多',exact:true}).click()
          await page.getByRole('menuitemcheckbox',{name:label,exact:true}).click()
          await frame.locator('html[data-reading=yes]').waitFor({state:'attached'})
        }else if(mode!=='wysiwyg')await page.getByRole('button',{name:label,exact:true}).click()
        const pane=frame.locator(selector+':visible')
        await pane.locator('p').filter({hasText:'Paragraph below.'}).waitFor({state:'attached'})
        await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
        await pane.locator('math mfrac').first().waitFor({state:'attached'})
        // Only inspect preview nodes; IR also keeps a visible source marker.
        const surfaces=mode==='wysiwyg'?pane.locator('.vditor-wysiwyg__preview'):
          mode==='ir'?pane.locator('.vditor-ir__preview'):pane
        const blockFor=lang=>surfaces.locator(':is(div,code).language-'+lang+':visible')
        let rendered=0
        for(const lang of ['plantuml','puml']){
          const block=blockFor(lang)
          const error=block.locator('.diagram-error')
          if(enabled){
            const img=block.locator('img[src^="blob:"]')
            await img.waitFor()
            await img.evaluate(image=>image.decode())
            assert.ok((await img.evaluate(image=>image.naturalWidth))>0)
            assert.equal(await error.count(),0)
            rendered++
          }else{
            await error.waitFor({state:'attached'})
            assert.match(await error.textContent(),/图表未渲染/)
            assert.equal(await block.locator('img').count(),0)
          }
        }
        await pane.evaluate(()=>document.fonts.ready)
        const labelKey=[name,width,mode].join('-')
        for(const [lang,lines] of (enabled?[['mermaid',mermaid]]:[['mermaid',mermaid],['plantuml',plantuml],['puml',puml]])){
          const block=blockFor(lang)
          await block.waitFor()
          assert.equal(await block.locator('img, svg, canvas').count(),0)
          let m=await layout(block,lines)
          // A mode transition may replace the preview between lookup and measurement.
          // Retry only a detached node, never a connected node that fails geometry.
          for(let attempt=0;m===null&&attempt<5;attempt++){
            await block.waitFor()
            m=await layout(block,lines)
          }
          assert.ok(m,labelKey+' '+lang+' preview stayed attached for measurement')
          observations.push({name:labelKey,lang,...m})
          if(evidence)await writeFile(path.join(evidence,'metrics.json'),JSON.stringify(observations,null,2))
          assert.equal(m.text.replace(/\n$/,''),lines.join('\n'),labelKey+' '+lang+' untouched fallback text')
          assert.ok(m.boundaries.every(Boolean),labelKey+' '+lang+' all lines are laid out')
          assert.ok(m.boundaries.every((line,i)=>i===0||line.y>m.boundaries[i-1].y+6),labelKey+' '+lang+' preserves source newlines')
          assert.ok(m.boundaries.every(line=>line.right<=m.contentRight+1),labelKey+' '+lang+' contained long line')
          if(width<=390)assert.ok(m.boundaries.some(line=>line.rows>1),labelKey+' '+lang+' wraps long unbroken identifier')
          if(width===320 && lang!=='mermaid'){
            assert.ok(m.indent,labelKey+' leading whitespace measured')
            // Four spaces plus this eight-letter token fit with adaptive padding.
            // Do not require arbitrarily long tokens to fit on their first row.
            assert.ok(Math.abs(m.indent.space.y-m.indent.token.y)<=1 && m.indent.token.x-m.indent.space.x>=18,
              labelKey+' source indent shares the short token’s first row')
          }
          if(lang==='mermaid')assert.ok(m.boundaries[1].x>m.boundaries[0].x+4 && m.boundaries[2].x>m.boundaries[1].x+4,labelKey+' keeps source indentation')
          assert.ok(m.scrollWidth<=m.pageWidth+1,labelKey+' '+lang+' not expanding the editor viewport')
        }
        if(mode==='sv')assert.equal(await frame.locator('textarea.vditor-sv:visible').inputValue(),note)
        assert.equal(await readFile(file,'utf8'),note,labelKey+' disk content unchanged')
        if(evidence)await page.screenshot({ path:path.join(evidence,labelKey+'.png') })
        console.log('PASS',labelKey,rendered?'(PlantUML and puml decoded)':'(PlantUML and puml fallback)')
      }
      assert.deepEqual(errors,[]);assert.deepEqual(external,[])
      await context.close()
    }
    await service.close();service=undefined
  }
}finally{
  await browser?.close();await service?.close()
  await rm(temp,{recursive:true,force:true,maxRetries:3})
}
