// Deterministic, bounded functional checks. No browser, sockets, or user data.
// Node >=24.11, in a built LocalMD checkout: node tests/pc-functional-matrix.mjs
// Repro: node tests/pc-functional-matrix.mjs --seed=12648430 --suite=tree --case=234
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {setTimeout as sleep} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'
registerHooks({resolve(spec,ctx,next){
  try {return next(spec,ctx)} catch(error) {
    if(error.code==='ERR_MODULE_NOT_FOUND' && spec.startsWith('.') && !/\.[a-z]+$/i.test(spec)) return next(spec+'.ts',ctx)
    throw error
  }
}})
const {reorder,sorted}=await import('../web/treeOrder.ts')
const {generateContents}=await import('../web/outlineText.ts')
const {encode,decode}=await import('../dist/server/storage/files.js')
const args=Object.fromEntries(process.argv.slice(2).map(s=>s.slice(2).split('=')))
const seed=Number(args.seed??12648430)
const one=args.case===undefined?null:Number(args.case)
if(!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff||one!==null&&(!Number.isSafeInteger(one)||one<0))throw Error('Invalid seed or case.')
const eq=(a,b,label)=>assert.deepStrictEqual(a,b,label)
const tick=performance.now()
function mixed(i,domain){return (i*65537+(seed%domain))%domain} // coprime to all domains below
function digits(n,radices){return radices.map(r=>{const v=n%r;n=Math.floor(n/r);return v})}
const all=[0,1,2,3,4,5,6]
const ids=all.map(i=>i%2?'d:notes/F'+i:'f:doc'+i)
const rows=all.map(i=>i%2?{key:'notes/F'+i,depth:1}:{key:'doc'+i,depth:1,file:{rootId:'notes',path:'file'+i+'.md'}})
const child={key:'subdoc',depth:2,file:{rootId:'notes',path:'F1/sub.md'}}
const memo=new Map()
function permutation(n){
  if(memo.has(n))return memo.get(n)
  const key=n,rest=all.slice(),out=[]
  for(let take=7;take;take--){out.push(rest.splice(n%take,1)[0]);n=Math.floor(n/take)}
  memo.set(key,out);return out
}
function tree(n){
  const [p,src,rank,mode]=digits(n,[5040,7,6,2]),dst=rank>=src?rank+1:rank
  const ord=permutation(p), a=ord[src], b=ord[dst], after=mode===1
  // Oracle specifies what to emit *at the target* while traversing original sibling list.
  const want=ord.flatMap(x=>x===a?[]:x===b?(after?[b,a]:[a,b]):[x])
  const view=ord.map(x=>rows[x]);view.splice(2,0,child)
  const old={'in:notes':ord.map(x=>ids[x]),'in:notes/F1':['f:subdoc']}
  const result=reorder(view,ids[a],ids[b],after,old)
  if(ord.every((v,j)=>v===want[j]))eq(result,undefined,'no-op triggers write')
  else {
    eq(result,{'in:notes':want.map(x=>ids[x]),'in:notes/F1':['f:subdoc']},'manual sibling ranks')
    eq(sorted(rows.slice(),result).map(x=>x.key),want.map(x=>rows[x].key),'persisted order actually rendered')
  }
  eq(old['in:notes'],ord.map(x=>ids[x]),'mutated previous ordering')
}
const begin='<!-- localmd:toc:start -->',end='<!-- localmd:toc:end -->'
const titles=[['Plan One','plan-one'],['索引 甲','索引-甲'],['Delta 2','delta-2'],['Été','été']]
const decorate=[x=>x,x=>'**'+x+'**',x=>'\x60'+x+'\x60',x=>'['+x+'](https://example.invalid/ref)']
function outline(n){
  const shapes=digits(n,[48,48,48,48])
  const sentinels=['正文','~~~md','# 围栏内的示例','~~~']
  const frontmatter=(n%3===0)?['---','title: Manual','---']:[]
  const prefix=[...frontmatter,'# 检查清单']
  const declared=[{title:'检查清单',slug:'检查清单',level:1}]
  const body=[...sentinels]
  shapes.forEach((d,j)=>{
    const [name,form,levelIndex]=digits(d,[4,4,3]),[title,slug]=titles[name]
    const level=levelIndex+2; declared.push({title,slug,level})
    body.push('#'.repeat(level)+' '+decorate[form](title)+(j%2===0?' ##':''),'内容 '+j)
  })
  const prior=n%2===0?[begin,'','- [旧目录](#old)','',end]:[]
  const text=[...prefix,'',...prior,...(prior.length?['']:[]),...body].join('\n')
  const result=generateContents(text)
  const seen=new Map()
  const ordered=declared.map(({slug,level,title})=>{
    const occurrence=seen.get(slug)??0;seen.set(slug,occurrence+1)
    return '  '.repeat(level-1)+'- ['+title+'](#'+slug+(occurrence?'-'+occurrence:'')+')'
  })
  const expected=[begin,'',...ordered,'',end].join('\n')
  eq(result.split(begin).length,2,'duplicated generated TOC')
  eq(result.slice(result.indexOf(begin),result.indexOf(end)+end.length),expected,'anchors, order, or nesting incorrect')
  eq(result.slice(0,result.indexOf(begin)).trimEnd(),prefix.join('\n'),'changed front matter or H1')
  eq(result.slice(result.indexOf(end)+end.length).trimStart(),body.join('\n'),'changed user content')
  eq(generateContents(result),result,'updating TOC is not idempotent')
}
const lines=['A','  B',' C ','\t项','Ω','汉字','🙂','が','é','e\u0301','**红**','[x](#x)','甲|乙','---','- [x] done','编号 17']
const endings=['\n','\r\n','\r']
function encoding(n){
  const [bom,style,trail,x,y,z,w]=digits(n,[2,3,2,16,16,16,16])
  const data=[x,y,z,w].map(i=>lines[i]); if(trail)data.push('')
  const eol=endings[style], raw=Buffer.from((bom?'\uFEFF':'')+data.join(eol),'utf8')
  const decoded=decode(raw)
  eq(decoded.warning,undefined,'valid UTF-8 document blocked')
  eq(decoded.text,data.join('\n'),'decoded logical lines')
  eq(decoded.format,{bom:!!bom,eol,finalNewline:!!trail},'format detected')
  eq(encode(decoded.text,decoded.format),raw,'no-edit bytes changed')
  // Real edit in the middle must preserve BOM, original separator, trailing newline, and untouched whitespace.
  const changed=[...data];changed[1]='編集 '+changed[1]
  eq(encode(changed.join('\n'),decoded.format),Buffer.from((bom?'\uFEFF':'')+changed.join(eol),'utf8'),'edit changed unrelated bytes')
}
const defs={tree:[250000,5040*7*6*2,tree],outline:[150000,48**4,outline],encoding:[100000,12*16**4,encoding]}
if(args.suite&&!Object.hasOwn(defs,args.suite)) throw Error('Unknown suite')
const summary={seed,kind:'in-process functional cases (not Chrome actions)',passed:0,failed:0,families:{}}
for(const [name,[count,domain,fn]] of Object.entries(defs)){
  if(args.suite&&args.suite!==name)continue
  const stop=one===null?count:one+1
  if(stop>count)throw Error('Case out of range')
  const start=performance.now(),r={passed:0,failed:0};summary.families[name]=r
  for(let i=one??0;i<stop;i++){
    const encoded=mixed(i,domain)
    try {fn(encoded);r.passed++;summary.passed++}catch(e){
      r.failed++;summary.failed++;console.error(JSON.stringify({name,seed,i,encoded,message:e.message,actual:e.actual,expected:e.expected}));break
    }
    if((i+1)%2048===0)await sleep(10)
  }
  r.ms=Math.round(performance.now()-start);console.log(JSON.stringify({name,...r}))
}
summary.ms=Math.round(performance.now()-tick)
console.log(JSON.stringify(summary))
if(summary.failed)process.exitCode=1
