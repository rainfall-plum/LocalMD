import {describe,it,expect,beforeAll,vi} from 'vitest'
import {createRequire} from 'node:module'
import {buildBlockModel,BLOCK_LIMITS} from '../editor/block-model'
import {planBlockTransaction} from '../editor/block-transaction'

const require=createRequire(import.meta.url)
let render
beforeAll(()=>{
  require('../node_modules/vditor/dist/js/lute/lute.min.js')
  const lute=globalThis.Lute.New();lute.SetHeadingID(true);render=s=>lute.RenderJSON(s)
})
const make=source=>{
  const r=buildBlockModel(source,7,render);expect(r.ok,r.reason+': '+JSON.stringify(source)).toBe(true);return r.model
}
const run=(m,first,last,type,options={})=>planBlockTransaction(m,{first,last},{type,...options},render)
const apply=(m,first,last,type,options={})=>{
  const p=run(m,first,last,type,options)
  expect(p.ok,p.reason).toBe(true);expect(p.kind).toBe('edit')
  expect(p.baseText).toBe(m.source);expect(p.baseRevision).toBe(m.revision)
  expect(m.source.slice(0,p.start)+p.replacement+m.source.slice(p.end)).toBe(p.expectedText)
  return p
}
const rawBlocks=m=>m.blocks.map(b=>m.source.slice(b.start,b.end))
const fenced='~~~~js\r\nconst s = "`";\r\n\r\n~~~inside\r\n~~~~'
const list='- [x] Parent\r\n  - nested **raw**\r\n    continuation  \r\n    second\r\n- [ ] next'
const table='| column | another |\n|:---|---:|\n| a | b |'
describe('revision-local top-level source ownership, actual pinned parser',()=>{
  it.each([
    ['adjacent headings/paragraph','# one\nfoo\n# two\nbar',['# one','foo','# two','bar']],
    ['duplicate text not fuzzy matched','A\n\nA\n\nA',['A','A','A']],
    ['setext','a title\n===\nbody',['a title\n===','body']],
    ['front matter','---\nx: 1\n---\n\nA',['---\nx: 1\n---','A']],
    ['reference context','[a][id]\n\n[id]: /path\n\nZ',['[a][id]','[id]: /path','Z']],
    ['fence interior whitespace','up\r\n\r\n'+fenced+'\r\n\r\ndown',['up',fenced,'down']],
    ['blank outer whitespace',' \r\n \t\r\nA  \r\n \r\nZ\r\n\r\n',['A  ','Z']],
    ['hard and soft break','line  \nnext\nlast\n\nq',['line  \nnext\nlast','q']],
    ['mixed independent types','# H\n\n'+list+'\r\n\r\n'+table+'\n\n> quote\n> lines',['# H',list,table,'> quote\n> lines']],
    ['task, bullet, task distinct root lists','- [x] done\n- item\n- [ ] next',['- [x] done','- item','- [ ] next']],
    ['loose nested list','- A\n\n  inner\n\n- B\n\nz',['- A\n\n  inner\n\n- B','z']],
    ['escaped markup + astral','a\\_b 中文😀\n\n**x**',['a\\_b 中文😀','**x**']],
    ['blank document',' \n\r\n',[]]
  ])('%s',(_label,source,expected)=>expect(rawBlocks(make(source))).toEqual(expected))
  it('freezes the public ranges and rejects a fabricated model',()=>{
    const m=make('p\n\nq');expect(Object.isFrozen(m.blocks[0])).toBe(true)
    expect(run({...m},0,0,'delete')).toEqual({ok:false,reason:'invalidModel'})
  })
  it('bounds source before any parse, rejects CR-only, unclosed fence, malformed AST and revision',()=>{
    const f=vi.fn(render)
    expect(buildBlockModel('x'.repeat(BLOCK_LIMITS.source+1),1,f).ok).toBe(false);expect(f).not.toHaveBeenCalled()
    expect(buildBlockModel('a'.repeat(32768)+'\n\n'+'b'.repeat(32768),1,f)).toEqual({ok:false,reason:'lineBudget'});expect(f).not.toHaveBeenCalled()
    expect(buildBlockModel('p\rz',1,f).ok).toBe(false)
    expect(buildBlockModel('```\nsource',1,render).ok).toBe(false)
    expect(buildBlockModel('ok',NaN,f).ok).toBe(false);expect(f).not.toHaveBeenCalled()
    expect(buildBlockModel('x',1,()=>'{bad').ok).toBe(false)
  })
  it('uses two parses for many ordinary blocks and no new parse for selection/copy',()=>{
    const f=vi.fn(render),source=Array.from({length:200},(_,i)=>'para '+i).join('\n\n')
    const b=buildBlockModel(source,1,f);expect(b.ok).toBe(true);expect(f).toHaveBeenCalledTimes(2)
    const p=planBlockTransaction(b.model,{first:20,last:40},{type:'copy'},f)
    expect(p.text.split('\n\n')).toHaveLength(21);expect(f).toHaveBeenCalledTimes(2)
    expect(planBlockTransaction(b.model,{first:3,last:4},{type:'move',before:1},f).ok).toBe(true)
    expect(f).toHaveBeenCalledTimes(3)
  })
})
describe('one exact patch and whole-candidate semantic validation',()=>{
  it('moves multi-selection with original heterogeneous gap, round-trips exact bytes',()=>{
    const source='\nA\r\n\r\nB  \n \t\n**C**\n\n\nD\r\n',m=make(source)
    const p=apply(m,1,2,'move',{before:4})
    expect(p.expectedText).toBe('\nA\r\n\r\nD\n\n\nB  \n \t\n**C**\r\n')
    expect(p.selection).toEqual({first:2,last:3})
    expect(apply(make(p.expectedText),2,3,'move',{before:1}).expectedText).toBe(source)
  })
  it.each([list,table,fenced,'> first\n>\n> - sub','a  \nB','- a\n\n  - nested\n    - deep'])('moves complex subtree as atomic exact source: %s',raw=>{
    const m=make('before\n\n'+raw+'\n\nafter')
    expect(apply(m,1,1,'move',{before:0}).expectedText).toBe(raw+'\n\nbefore\n\nafter')
    expect(run(m,1,1,'copy').text).toBe(raw)
  })
  it('removing intervening paragraph cannot merge top-level lists or paragraphs',()=>{
    const m=make('- A\n\nPivot\n\n- B\n\nLast')
    for(const [t,o] of [['delete',{}],['move',{before:4}]]){
      expect(run(m,1,1,t,o)).toEqual({ok:false,reason:'wouldChangeStructure'})
    }
    expect(run(make('a\n# H\nb'),1,1,'delete').ok).toBe(false)
  })
  it('duplicates selection, preserves CRLF, and selects the duplicate',()=>{
    const m=make('A\r\n\r\nB\r\n\r\nC\r\n'),p=apply(m,0,1,'duplicate')
    expect(p.expectedText).toBe('A\r\n\r\nB\r\n\r\nA\r\n\r\nB\r\n\r\nC\r\n')
    expect(p.selection).toEqual({first:2,last:3})
    expect(run(make('# A {custom}\n\nB'),0,0,'duplicate').ok).toBe(false)
  })
  it.each([[0,0,'B\n\nC\n'],[1,1,'A\n\nC\n'],[2,2,'A\n\nB\n'],[0,2,'\n']])('deletes %d..%d', (a,b,want)=>{
    expect(apply(make('A\n\nB\n\nC\n'),a,b,'delete').expectedText).toBe(want)
  })
  it('only converts intended markers, and preserves inline source',()=>{
    const a='__A__ 与 `code`',m=make(a+'\r\n\r\n# B\r\n')
    const p=apply(m,0,1,'convert',{to:'h3'})
    expect(p.expectedText).toBe('### '+a+'\r\n\r\n### B\r\n')
    expect(apply(make(p.expectedText),0,1,'convert',{to:'paragraph'}).expectedText).toBe(a+'\r\n\r\nB\r\n')
  })
  it.each([['# - a','paragraph'],['# > x','paragraph'],['# hi ###','h2'],['title\n===','h2'],['A\nB','h2'],['# X {anchor}','paragraph'],['- A\n  - nested','h2']])('rejects ambiguous conversion %s', (s,to)=>{
    expect(run(make(s),0,0,'convert',{to}).ok).toBe(false)
  })
  it.each([['bullet','- '],['ordered','1. '],['quote','> ']])('converts flat text to %s and back byte-exactly',(to,mark)=>{
    const content='parent **bold** \u4e2d\u6587',source=content+'\r\n\r\nafter\r\n'
    const p=apply(make(source),0,0,'convert',{to})
    expect(p.expectedText).toBe(mark+source)
    expect(apply(make(p.expectedText),0,0,'convert',{to:'paragraph'}).expectedText).toBe(source)
  })
  it('refuses conversion producing a merged list or flattening nested quote/checkbox',()=>{
    expect(run(make('A\n\nB'),0,1,'convert',{to:'bullet'}).ok).toBe(false)
    expect(run(make('- [x] done'),0,0,'convert',{to:'paragraph'}).ok).toBe(false)
    expect(run(make('> - child'),0,0,'convert',{to:'paragraph'}).ok).toBe(false)
  })
  it('literal managed comments inside fenced code remain movable; preserves BOM and TOML as barriers',()=>{
    const code='```md\n<!-- localmd:toc:start -->\n```',m=make('P\n\n'+code+'\n\nQ')
    expect(apply(m,1,1,'move',{before:0}).expectedText.startsWith(code)).toBe(true)
    const pre=make('+++\nshort value\n+++\n\nA\n\nB')
    expect(pre.blocks[0].protected).toBe(true)
    const bom=make('\ufeffA\r\n\r\nB\r\n\r\nC')
    expect(bom.blocks[0].protected).toBe(true)
    expect(apply(bom,2,2,'move',{before:1}).expectedText).toBe('\ufeffA\r\n\r\nC\r\n\r\nB')
  })
  it('rejects bogus ranges, turn-in-place drag and out-of-bounds destinations',()=>{
    const m=make('A\n\nB')
    for(const [a,b,d] of [[1,0,0],[-1,0,1],[0,3,0],[0,0,1],[0,0,0],[0,0,3],[0,0,-1],[0,0,1.2]])
      expect(run(m,a,b,'move',{before:d}).ok).toBe(false)
  })
  it('cannot retarget a surviving anchor by insertion, deletion, reordering or equivalent normalized titles',()=>{
    const m=make('# A\n\n# A-1\n\n[Go](#a-1)')
    expect(run(m,0,0,'duplicate')).toEqual({ok:false,reason:'wouldRetargetHeading'})
    const folded=make('# A\n\n- # `lmd:toggle` A\n  - child\n\n[Go](#a-1)')
    expect(run(folded,0,0,'duplicate')).toEqual({ok:false,reason:'wouldRetargetHeading'})
    const d=make('# First\n\n# Same\n\nBody for second\n\n# Same\n\n[Go](#same-1)')
    expect(run(d,1,2,'move',{before:4}).ok).toBe(false)
    expect(run(d,1,1,'delete').ok).toBe(false)
    expect(run(make('# First\n\n# 中文?!\n\n# 中文'),1,1,'move',{before:3}).ok).toBe(false)
    expect(apply(m,1,1,'move',{before:0}).selection).toEqual({first:0,last:0})
  })
  it('guards frontmatter, managed TOC body and generated index, but permits unrelated edits after them',()=>{
    const m=make('---\nx: 1\n---\n\n<!-- localmd:toc:start -->\n\n- [H](#h)\n\n<!-- localmd:toc:end -->\n\nP\n\nQ')
    expect(m.blocks.map(b=>b.protected)).toEqual([true,true,true,true,false,false])
    expect(run(m,2,2,'delete').ok).toBe(false);expect(run(m,4,5,'move',{before:2}).ok).toBe(false)
    expect(apply(m,5,5,'move',{before:4}).expectedText.endsWith('Q\n\nP')).toBe(true)
    const ix=make('<!-- localmd:directory-index-v1 x -->\n\n# Heading\n\nP')
    expect(ix.blocks.every(b=>b.protected)).toBe(true)
    expect(buildBlockModel('<!-- localmd:toc:start -->\n\nA',2,render).ok).toBe(false)
  })
  it('protects reference definitions, fold markers, and refuses changing link resolutions',()=>{
    const m=make('[A][id]\n\n[id]: ./a.md\n\n- `lmd:toggle` parent\n  - child\n\nplain')
    expect(m.blocks.map(b=>b.protected)).toEqual([false,true,true,false])
    expect(run(m,1,1,'delete').ok).toBe(false);expect(run(m,2,2,'delete').ok).toBe(false)
  })
  it('only permits complete, independently proved folded list roots to move',()=>{
    const fold='- `lmd:toggle` title\n\n  - child\n    - `lmd:toggle` Nested\n      - grandchild',m=make('Alpha\n\n'+fold+'\n\nBravo')
    expect(m.blocks[1].protected).toBe(true);expect(m.blocks[1].movable).toBe(true)
    expect(apply(m,1,1,'move',{before:0}).expectedText).toBe(fold+'\n\nAlpha\n\nBravo')
    expect(apply(m,0,0,'move',{before:2}).expectedText).toBe(fold+'\n\nAlpha\n\nBravo')
    for(const type of ['delete','duplicate','convert'])expect(run(m,1,1,type,{to:'paragraph'}).ok).toBe(false)
    for(const invalid of ['Use `lmd:toggle` here','- `lmd:toggle` not a fold','- `lmd:toggle` A\n  - `LMD:TOGGLE` literal']){
      const x=make('Alpha\n\n'+invalid+'\n\nBravo')
      expect(x.blocks[1].movable).toBe(false)
      expect(run(x,0,0,'move',{before:2})).toEqual({ok:false,reason:'protectedBoundary'})
    }
    const anchored=make('# A\n\n- # `lmd:toggle` A\n  - child\n\n[Go](#a-1)')
    expect(run(anchored,1,1,'move',{before:0})).toEqual({ok:false,reason:'wouldRetargetHeading'})
    const managed=make('<!-- localmd:directory-index-v1 x -->\n\n'+fold+'\n\nOrdinary')
    expect(managed.blocks.every(b=>!b.movable)).toBe(true)
  })
})
