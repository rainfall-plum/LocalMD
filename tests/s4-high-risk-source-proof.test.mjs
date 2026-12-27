// Independent S4 source proof high-risk contract. The generic proof checks
// caller-owned range/evidence/identity; it is NOT a DOM-to-source parser.
import {expect,it,beforeAll,vi} from 'vitest'
import {createRequire} from 'node:module'
import {createSourceSnapshot,proveSourceRange,applySourceEdits,validateSourceEdits} from '../editor/source-proof'
import {inspectSourceList,planSourceList,sourceListProof} from '../editor/source-list-indent'
import {changeHeadingLevels,sameHeadingDocument} from '../editor/heading-levels'
const req=createRequire(import.meta.url),tick=String.fromCharCode(96),fence=tick.repeat(3)
let render
beforeAll(()=>{req('../node_modules/vditor/dist/js/lute/lute.min.js');const l=globalThis.Lute.New();l.SetHeadingID(true);render=s=>l.RenderJSON(s)})
const clear={confidence:'exact',protection:'clear',witness:'explicit-source-selection'}
const token='SAME \u{1f600}'
const complex=[
 '# User guard','',fence+'md','- '+token,'- '+token,fence,'',
 '<pre>','- '+token,'- '+token,'</pre>','',
 '| H | V |','| --- | --- |','| '+token+' | '+token+' |','',
 '> '+token,'> '+token,'',
 '<!-- localmd:toc:start -->','- ['+token+'](#same)','<!-- localmd:toc:end -->','',
 '- '+tick+'lmd:toggle'+tick+' Fold','  - '+token,'',
 token,'',token
]
function proved(s,start,end,insert,expected){
 const p=proveSourceRange(s,{start,end},clear,expected)
 expect(p.ok).toBe(true);return {proof:p.proof,insert}
}
it.each([['LF',false,'\n'],['CRLF+BOM',true,'\r\n'],['CR-only+BOM',true,'\r']])('uses only the explicit source selection for duplicate literal text across containers (%s)',(_id,bom,eol)=>{
 const text=(bom?'\ufeff':'')+complex.join(eol)+eol
 // These offsets belong to a real source-text selection, not a match made
 // against a rich DOM label. All earlier identical Markdown/text remain.
 const start=text.lastIndexOf(token),end=start+token.length,insert='CHANGED \u{1f469}\u200d\u{1f4bb} e\u0301'
 const snap=createSourceSnapshot(text,{docId:'separate-fixture',sourceRevision:1,dialect:'lute',epoch:7})
 const edit=proved(snap,start,end,insert,token),result=applySourceEdits(snap,[edit])
 expect(result).toEqual({ok:true,text:text.slice(0,start)+insert+text.slice(end)})
 expect(Buffer.from(result.text.slice(0,start))).toEqual(Buffer.from(text.slice(0,start)))
 expect(Buffer.from(result.text.slice(start+insert.length))).toEqual(Buffer.from(text.slice(end)))
 expect(snap.source).toBe(text)
})
it.each(['fence preview','unknown raw HTML','same-content table','nested quote','TOC comment look-alike','hidden fold child'])('does not upgrade an owner-reported ambiguous rich mapping merely because the selected bytes match: %s',owner=>{
 const source=complex.join('\n'),snap=createSourceSnapshot(source),start=source.indexOf(token),end=start+token.length
 expect(proveSourceRange(snap,{start,end},{confidence:'ambiguous',protection:'unknown',witness:owner},token)).toEqual({ok:false,reason:'notExact'})
})
it.each(['mixed fence selection','hidden fold boundary','mixed EOL file warning','read-only syntax marker'])('refuses owner-reported protection even with a valid UTF16 slice: %s',owner=>{
 const source=complex.join('\n'),snap=createSourceSnapshot(source),start=source.indexOf(token)
 expect(proveSourceRange(snap,{start,end:start+token.length},{confidence:'exact',protection:'known',witness:owner},token)).toEqual({ok:false,reason:'protected'})
})
it('atomic edit set refuses a stale proof for identical content even when the first source edit is valid',()=>{
 const source=complex.join('\n')
 const active=Object.freeze({source,docId:'new-doc',sourceRevision:8,dialect:'lute',epoch:3,dirty:false})
 const previous=Object.freeze({...active,docId:'previous-doc'})
 const x=source.indexOf(token),y=source.lastIndexOf(token)
 const a=proved(active,x,x+token.length,'A',token),b=proved(previous,y,y+token.length,'B',token)
 expect(validateSourceEdits(active,[a,b])).toEqual({ok:false,reason:'staleRevision'})
 expect(applySourceEdits(active,[a,b])).toEqual({ok:false,reason:'staleRevision'})
 expect(active.source).toBe(source)
 const c=proved(active,y,y+token.length,'B',token)
 expect(applySourceEdits(active,[c,a])).toEqual({ok:true,text:source.slice(0,x)+'A'+source.slice(x+token.length,y)+'B'+source.slice(y+token.length)})
})
it('does not let a local owner move a UTF16 split surrogate or forge a proof from same-looking text',()=>{
 const source=complex.join('\n'),snap=createSourceSnapshot(source)
 const emoji=source.indexOf('\u{1f600}')
 expect(proveSourceRange(snap,{start:emoji+1,end:emoji+1},clear)).toEqual({ok:false,reason:'splitSurrogate'})
 const e=proved(snap,emoji,emoji+2,'\u{1f600}','\u{1f600}')
 expect(applySourceEdits(snap,[{proof:e.proof,insert:'\ud800'}])).toEqual({ok:false,reason:'invalidInsert'})
 expect(applySourceEdits(snap,[{...e,proof:{...e.proof}}])).toEqual({ok:false,reason:'invalidProof'})
})
it('real compact list planner proves the selected duplicate emoji leaf prefix only, not its text identity',()=>{
 const source=['- '+token,'- '+token,'- '+token].join('\r\n')+'\r\n'
 const line=source.lastIndexOf('- '+token),start=line+2,end=start+token.length
 const plan=planSourceList(source,start,end,false,render);expect(plan).toBeTruthy()
 const real=sourceListProof(plan);expect(real).toBeTruthy()
 expect(real.edit.proof.range).toEqual({start:line,end:line})
 expect(real.edit.proof.before).toBe('')
 expect(real.edit.insert).toBe('  ')
 expect(real.edit.proof.evidence.witness).toBe('compact-list-leaf-prefix')
 expect(applySourceEdits(real.snapshot,[real.edit])).toEqual({ok:true,text:source.slice(0,line)+'  '+source.slice(line)})
 expect(sourceListProof({...plan})).toBeUndefined() // no copied plan identity
 expect(applySourceEdits(createSourceSnapshot(source),[real.edit])).toEqual({ok:false,reason:'staleRevision'})
})
const fakeRows='- '+token+'\n- '+token
it.each([
 ['fenced',fence+'md\n'+fakeRows+'\n'+fence+'\n\n'+fakeRows],
 ['raw HTML','<pre>\n'+fakeRows+'\n</pre>\n\n'+fakeRows],
 ['comment','<!--\n'+fakeRows+'\n-->\n\n'+fakeRows]
])('real Lute list owner cannot claim a source mutation proof for duplicate literal list syntax in %s',(_id,source)=>{
 const at=source.indexOf(token,source.indexOf(token)+token.length)+token.length
 const selection=inspectSourceList(source,at,at,false,render)
 expect(selection.plan===undefined||selection.plan===null).toBe(true)
 if(selection.plan)expect(sourceListProof(selection.plan)).toBeUndefined()
})
it.each([
 ['quote','> - Parent\n> - '+token],
 ['task','- Parent\n- [x] '+token],
 ['inline-code','- Parent\n- '+tick+token+tick],
 ['child subtree','- Parent\n- '+token+'\n  - Dependent'],
 ['TOC generated list','<!-- localmd:toc:start -->\n\n- Parent\n- '+token+'\n\n<!-- localmd:toc:end -->'],
 ['non-root literal prefix',fence+'md\n- '+token+'\n'+fence+'\n\n- Parent\n- '+token],
 ['authored numbering','1. Parent\n7. '+token+'\n9. End']
])('existing legacy owner behavior cannot be silently relabeled as a migrated source proof: %s',(_id,source)=>{
 const at=source.lastIndexOf(token)+token.length
 const plan=planSourceList(source,at,at,false,render)
 if(plan)expect(sourceListProof(plan)).toBeUndefined()
})
it('an unsafe UTF16 selection inside a duplicate compact list cannot advertise the new proven write',()=>{
 const source='- Parent\n- '+token+'\n- End',inside=source.indexOf('\u{1f600}')+1
 const plan=planSourceList(source,inside,inside,false,render)
 if(plan)expect(sourceListProof(plan)).toBeUndefined()
})
it('actual heading owner with pinned AST witness edits only real markers, leaving identical text in code/HTML/table/comments intact',()=>{
 const lines=['## '+token+' {first}','',fence+'md','## '+token,fence,'','<pre>','## '+token,'</pre>','',
 '| H | V |','| --- | --- |','| ## '+token+' | keep |','',
 '<!--','## '+token,'-->','','> ## '+token+' {quote}','','## '+token+' {second}','','Tail \u{1f469}\u200d\u{1f4bb}']
 const source=lines.join('\r\n')+'\r\n',snapshot=createSourceSnapshot(source,{docId:'qa',sourceRevision:12,dialect:'pinned-lute',epoch:2})
 const expected=source.replace('## '+token+' {first}','# '+token+' {first}').replace('> ## '+token+' {quote}','> # '+token+' {quote}').replace('## '+token+' {second}','# '+token+' {second}')
 const result=changeHeadingLevels(source,source,'promote',render,undefined,snapshot)
 expect(result.sourceSnapshot).toBe(snapshot);expect(result.changed).toBe(3)
 expect(result.text).toBe(expected);expect(sameHeadingDocument(source,expected,result.levels,render)).toBe(true)
 const at=source.lastIndexOf('\u{1f469}')
 expect(result.text.slice(result.mapPosition(at),result.mapPosition(at+5))).toBe('\u{1f469}\u200d\u{1f4bb}')
})
it('heading owner refuses an unproved stale source revision before even invoking Lute',()=>{
 const source='## '+token+'\n\n'+fence+'md\n## '+token+'\n'+fence
 const parser=vi.fn(render),snap=createSourceSnapshot(source+'\n',{docId:'qa',sourceRevision:3,epoch:1,dialect:'pinned-lute'})
 expect(()=>changeHeadingLevels(source,source,'promote',parser,undefined,snap)).toThrow(/\u539f\u6587/)
 expect(parser).not.toHaveBeenCalled()
})
