// Independent read-only pinned Lute proof tests. No DOM, app, files, clipboard,
// service, network, npm install or test writes. This is not browser acceptance.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
const require=createRequire(process.env.LOCALMD_TEST_PACKAGE||new URL('../package.json',import.meta.url))
require('vditor/dist/js/lute/lute.min.js')
const lute=globalThis.Lute.New();lute.SetHeadingID(true)
const entry=fileURLToPath(new URL('../editor/block-gap-proof.ts',import.meta.url))
const code=await require('esbuild').build({entryPoints:[entry],platform:'node',bundle:true,format:'esm',write:false})
const {proveParagraphGapProjection:p}=await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].contents).toString('base64'))
const render=s=>lute.RenderJSON(s)
const whole=s=>({start:0,end:s.length})
const modes={wys:s=>lute.VditorDOM2Md(lute.Md2VditorDOM(s)),ir:s=>lute.VditorIRDOM2Md(lute.Md2VditorIRDOM(s))}
function project(s,mode){return modes[mode](s).replace(/\n+$/,'')+(s.match(/\n+$/)?.[0]??'')}
let count=0;const test=(name,f)=>{f();count++;console.log('PASS '+name)}
for(const mode of Object.keys(modes)){
 for(const raw of ['# H\nContent','A\n\n\nB','## A\n# B','# 标题\n内容','Repeat\n\n\nRepeat\n','A\n\n\nB\n\n\nC','# A\nB\n\n\nC\n']){
  test(mode+' positive '+JSON.stringify(raw),()=>{
   const view=project(raw,mode),w=p(raw,view,whole(raw),render);assert.ok(w);assert.ok(w.changedGaps>=1);assert.equal(w.project(0),0)
   assert.equal(w.project(raw.length),view.length);assert.equal(render(raw),render(view));assert.equal(project(view,mode),view)
  })
 }
 for(const raw of ['A  \nB','A\nB','- a\n\n- b\n\n\nB','- [X] On\n\n\nB','~~~js\n1\n~~~\n\n\nB','# Heading ###\n\n\nB','A\n\n\n[Read][id]\n\n[id]: a.md','A\n\n\n# H {id}','A\n\n\n![x](img.png)','A\n\n\nA[^n]\n\n[^n]: N','A\n\n\n<!-- localmd:toc:start -->','- `lmd:toggle` X\n  - y\n\n\nP','A\r\n\r\n\r\nB','\ufeffA\n\n\nB','A\n\n \t\nB','---\ntitle: abc\n---\n\n\nB','A\n\n\n| X |\n| --- |\n| Y |','A\n\n\n<p>Hi</p>','A\n\n\n**B**','\nA\n\n\nB'])
   test(mode+' negative '+JSON.stringify(raw),()=>assert.equal(p(raw,project(raw,mode),whole(raw),render),undefined))
}
for(const [key,r,v] of [['source lines differ','A\n\n\nB','A\n\nC'],['soft break collapse','A\nB','A\n\nB'],['lose terminal','A\n\n\nB\n','A\n\nB'],['reordered','A\n\n\nB','B\n\nA'],['add gap not canonical','A\n\nB','A\n\n\nB'],['no change','A\n\nB','A\n\nB'],['empty','A\n\n\nB',''],['input whitespace','A \n\n\nB','A\n\nB']])
 test(key,()=>assert.equal(p(r,v,whole(r),render),undefined))
test('range excludes changed gap',()=>assert.equal(p('A\n\n\nB','A\n\nB',{start:2,end:5},render),undefined))
test('both changed seams must be in scope',()=>assert.equal(p('A\n\n\nB\n\n\nC','A\n\nB\n\nC',{start:1,end:5},render),undefined))
test('out-of-scope unchanged sections retained',()=>{const w=p('A\n\n\nB\n\nZ','A\n\nB\n\nZ',{start:1,end:4},render);assert.ok(w);assert.equal(w.project(3),undefined);assert.equal(w.project(4),3);assert.equal(w.project(7),6)})
test('astral CJK mapper refuses halves',()=>{const r='𠀀\n\n\n人',w=p(r,'𠀀\n\n人',whole(r),render);assert.ok(w);assert.equal(w.project(1),undefined);assert.equal(w.project(2),2);assert.equal(w.project(5),4)})
test('malformed AST renderer refused',()=>{const r='A\n\n\nB';for(const f of [()=>'{',()=>{throw Error()},()=>JSON.stringify({Type:'NodeDocument',Children:[]})])assert.equal(p(r,'A\n\nB',whole(r),f),undefined)})
test('full AST equality required, not just visible content',()=>{const r='A\n\n\nB',v='A\n\nB',f=s=>{const ast=JSON.parse(render(s));if(s===v)ast.Children[0].ChangedMeta=1;return JSON.stringify(ast)};assert.equal(p(r,v,whole(r),f),undefined)})
test('oversize early refusal and malformed ranges',()=>{const r='a'.repeat(16384)+'\n\n\nb',v='a'.repeat(16384)+'\n\nb';let calls=0;const f=()=>{calls++;return ''};assert.equal(p(r,v,whole(r),f),undefined);assert.equal(p('A\n\n\nB','A\n\nB',{start:NaN,end:5},f),undefined);assert.equal(calls,0)})
console.log('RESULT pure pinned Lute proves '+count+'/'+count+' (no browser acceptance)')
