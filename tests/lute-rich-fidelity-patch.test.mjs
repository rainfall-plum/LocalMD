import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {spawnSync} from 'node:child_process'
import {expect,test} from 'vitest'
import {patchLuteAutolink} from '../editor/lute-autolink-patch.mjs'
import {patchLuteRichFidelity,LUTE_RICH_BASE_SHA256} from '../editor/lute-rich-fidelity-patch.mjs'
import {createHash} from 'node:crypto'

const require=createRequire(import.meta.url),vendor=require.resolve('vditor/dist/js/lute/lute.min.js')
const original=readFileSync(vendor,'utf8'),base=patchLuteAutolink(original),tick=String.fromCharCode(96),slash=String.fromCharCode(92)
const cases=[
 '![red '+slash+'] line](sample.png "QA title")',
 '![a &amp; b](sample.png)',
 '![a "b" c](sample.png "Title")',
 '![a *em* b](sample.png)',
 '![a '+tick+'x'+tick+' b](sample.png)',
 '![中国'+slash+'] 羊](sample.png "中文")',
 '![a [b] c](sample.png)',
 '[link '+slash+'] edge](Lobby.md)',
 'Hard'+slash+'\nbreak',
 'Soft\nline',
 '# Heading\n\n- [ ] Task\n\n'+tick.repeat(3)+'js\nconst x = 1;\n'+tick.repeat(3),
 '| Key | Value |\n| --- | --- |\n| a | b |'
]
const sha=s=>createHash('sha256').update(s).digest('hex')
test('new renderer patch requires the exact S6 vendor input and is deterministic',()=>{
 expect(sha(base)).toBe(LUTE_RICH_BASE_SHA256)
 const next=patchLuteRichFidelity(base)
 expect(patchLuteRichFidelity(base)).toBe(next)
 for(const other of [original,base+' ',next])expect(()=>patchLuteRichFidelity(other)).toThrow(/Pinned Lute/)
 expect(readFileSync(vendor,'utf8')).toBe(original)
})
function project(source){
 // Independent, short-lived Node processes: no open browser, network,
 // mutable shared vendor or user file. Lute is a generated CommonJS module.
 const helper=String.raw`const Module=require('node:module'),fs=require('node:fs');const msg=JSON.parse(fs.readFileSync(0,'utf8'));const mod=new Module(msg.file);mod.filename=msg.file;mod._compile(msg.source,msg.file);const l=Lute.New();l.SetSanitize(true);console.log(JSON.stringify(msg.cases.map(s=>({md:s,ast:l.RenderJSON(s),preview:l.Md2HTML(s),wys:l.Md2VditorDOM(s),ir:l.Md2VditorIRDOM(s)}))))`
 const result=spawnSync(process.execPath,['-e',helper],{input:JSON.stringify({file:vendor,source,cases}),encoding:'utf8',maxBuffer:8*1024*1024,windowsHide:true})
 expect(result.status,result.stderr).toBe(0)
 return JSON.parse(result.stdout)
}
test('image label escapes/quotes/caret markup and physical hard/soft break identity',()=>{
 const before=project(base),after=project(patchLuteRichFidelity(base))
 for(let i=0;i<cases.length;i++){
  // The public parser/preview AST stays byte-identical. Only the rich
  // projection of the affected element changes.
  expect(after[i].ast).toBe(before[i].ast)
  expect(after[i].preview).toBe(before[i].preview)
 }
 const wanted=['red ] line','a &amp; b','a &#34;b&#34; c','a em b','a x b','中国] 羊','a [b] c']
 for(let i=0;i<wanted.length;i++){
  for(const mode of ['wys','ir']){
   expect(after[i][mode]).toContain('alt="'+wanted[i]+'"')
   expect(after[i][mode]).not.toMatch(/alt="[^"]*<span|alt="[^"]*<\/code/)
  }
 }
 expect(after[0].ir).toContain('title="QA title"')
 expect(after[5].ir).toContain('title="中文"')
 expect(after[8].wys).toContain('data-lmd-hard-break="1"')
 expect(after[8].ir).toContain('data-lmd-hard-break="1"')
 for(let i of [7,9,10,11])for(const mode of ['wys','ir'])expect(after[i][mode]).toBe(before[i][mode])
},12000)
