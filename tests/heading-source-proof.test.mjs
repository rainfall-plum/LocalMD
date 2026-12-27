import {expect,it,beforeAll} from 'vitest'
import {createRequire} from 'node:module'
import {changeHeadingLevels,sameHeadingDocument} from '../editor/heading-levels'
import {createSourceSnapshot} from '../editor/source-proof'
const require=createRequire(import.meta.url)
let render
beforeAll(()=>{require('../node_modules/vditor/dist/js/lute/lute.min.js');const l=globalThis.Lute.New();l.SetHeadingID(true);render=s=>l.RenderJSON(s)})
const apply=(md,action,baseline=md,snapshot)=>changeHeadingLevels(md,baseline,action,render,undefined,snapshot)
const fence='`'.repeat(3)
it('binds exact snapshot revision on all paths and refuses dirty/stale or forged event snapshots before Lute',()=>{
 const md='## Title\n\n😀 Body\n',snapshot=Object.freeze({docId:'fixture',epoch:7,sourceRevision:2,source:md,dirty:false,dialect:'pinned-lute'})
 const result=apply(md,'promote',md,snapshot);expect(result.text).toBe('# Title\n\n😀 Body\n');expect(result.sourceSnapshot).toBe(snapshot)
 const noParse=()=>{throw Error('invalid source should not parse')}
 const run=(source,snap,action='promote')=>changeHeadingLevels(source,source,action,noParse,undefined,snap)
 for(const snap of [{...snapshot,source:'# Other'}, {...snapshot,dirty:true}, {...createSourceSnapshot(md)},createSourceSnapshot(md,{dirty:true})]){
   for(const action of ['promote','reset'])expect(()=>run(md,snap,action)).toThrow(/\u539f\u6587/)
 }
 expect(run(md,snapshot,'reset').sourceSnapshot).toBe(snapshot)
})
it('refuses a structurally compatible snapshot mutated during parser callbacks, before or after edit proof',()=>{
 const md='## Title\n\nBody.\n'
 for(const mutateAt of [1,2,3]){
  const snap={docId:'fixture',epoch:4,sourceRevision:1,source:md,dirty:false,dialect:'lute'};let calls=0
  expect(()=>changeHeadingLevels(md,md,'promote',text=>{const ast=render(text);if(++calls===mutateAt)snap.sourceRevision++;return ast},undefined,snap)).toThrow(/\u539f\u6587/)
 }
 const stale={docId:'fixture',epoch:4,sourceRevision:1,source:md,dirty:false,dialect:'lute'}
 expect(()=>changeHeadingLevels(md,md,'promote',text=>{stale.source=md.replace('Body.','Body. ');return render(text)},undefined,stale)).toThrow(/\u539f\u6587/)
})
it('does not reuse a truncated 256-byte/context prefix as heading identity',()=>{
 const L='L'.repeat(256),R='R'.repeat(256),baseline=L+'-old-left\n\n## Same\n\n'+R+'-old-right\n\nLeft B\n\n##### Same\n\nBody B\n'
 const current=L+'-new-left\n\n###### Same\n\n'+R+'-new-right\n\nLeft B\n\n# Same\n\nBody B\n'
 const r=apply(current,'reset',baseline);expect(r.text).toBe(current.replace('\n# Same\n','\n##### Same\n'));expect(r.changed).toBe(1);expect(r.unmatched).toBe(1)
 // Exact neutral bytes still prove level-only changes to the same document,
 // even with over-limit neighboring text (do not disable ordinary reset).
 const edited=baseline.replace('\n## Same\n','\n###### Same\n').replace('\n##### Same\n','\n# Same\n');expect(apply(edited,'reset',baseline).text).toBe(baseline)
})
it('does not borrow a farther neighbor when the nearest row is unprovable',()=>{
 const long='Z'.repeat(257)
 const base='Far A\n\n'+long+'A\n\n## Same\n\n'+long+'X\n\nFar B\n\n'+long+'B\n\n##### Same\n\n'+long+'Y\n'
 const now='Far A\n\n'+long+'editedA\n\n###### Same\n\n'+long+'editedX\n\nFar B\n\n'+long+'editedB\n\n# Same\n\n'+long+'editedY\n'
 const r=apply(now,'reset',base);expect(r.text).toBe(now);expect(r.unmatched).toBe(2)
})
it('keeps exact short-neighbor duplicate-title reorder matching, but declines ambiguous duplicate context',()=>{
 const base='Left A\n\n## Same\n\nBody A\n\nLeft B\n\n##### Same\n\nBody B\n'
 const now='Left B\n\n# Same\n\nBody B\n\nLeft A\n\n###### Same\n\nBody A\n'
 expect(apply(now,'reset',base).text).toBe('Left B\n\n##### Same\n\nBody B\n\nLeft A\n\n## Same\n\nBody A\n')
 const duplicate='Left\n\n## Same\n\nRight\n\nLeft\n\n##### Same\n\nRight\n',ambiguous='Left\n\n###### Same\n\nRight\n\nLeft\n\n# Same\n\nRight\n\nUnrelated change\n'
 const r=apply(ambiguous,'reset',duplicate);expect(r.text).toBe(ambiguous);expect(r.unmatched).toBe(2)
})
it('retains normal uniquely anchored rename and uniquely titled level reset',()=>{
 const old='### Old {author-id}\n\n## Unique\n',now='###### Renamed 😀 {author-id}\n\n# Unique\n'
 expect(apply(now,'reset',old).text).toBe('### Renamed 😀 {author-id}\n\n## Unique\n')
 const preciseOld='## Name {id} after\n',preciseNow='###### Renamed {id} after\n';expect(apply(preciseNow,'reset',preciseOld).text).toBe('## Renamed {id} after\n')
})
it('does not mistake a raw literal/anchor pair or duplicate identity for a unique proved source ID',()=>{
 const duplicateToken='**Negated** `sample {same}` '
 const old='## '+duplicateToken+'Old {same}\n',now='###### '+duplicateToken+'Renamed {same}\n'
 const ambiguous=apply(now,'reset',old);expect(ambiguous.text).toBe(now);expect(ambiguous.unmatched).toBe(1)
 // Unresolved raw anchor occurrences still count towards the AST ID bucket,
 // so the other heading with that ID must not accidentally become unique.
 const base='## A `literal {dup}` {dup}\n\n##### B {dup}\n',current='###### Changed A `literal {dup}` {dup}\n\n# Changed B {dup}\n'
 const r=apply(current,'reset',base);expect(r.text).toBe(current);expect(r.unmatched).toBe(2)
})
it('proves only actual Markdown marker ranges with CRLF, BOM guard, nested quote/list, HTML/fence and UTF16',()=>{
 const md='\ufeffBOM guard\r\n\r\n## **😀 title** {author-id} ###\r\n\r\n> ### Quoted\r\n\r\n- #### List\r\n\r\n'+fence+'md\r\n## not-heading {bad}\r\n'+fence+'\r\n\r\n<!--\r\n## not-heading either\r\n-->\r\n\r\n    ### indented\r\n\r\n###### Boundary\r\n'
 const expected=md.replace('## **😀','# **😀').replace('> ### Quoted','> ## Quoted').replace('- #### List','- ### List').replace('###### Boundary','##### Boundary')
 const r=apply(md,'promote');expect(r.text).toBe(expected);expect(r.levels).toEqual([1,2,3,5]);expect(r.directAtx).toBe(true);expect(sameHeadingDocument(md,expected,r.levels,render)).toBe(true)
 const emojiAt=md.indexOf('😀');expect(r.text.slice(r.mapPosition(emojiAt),r.mapPosition(emojiAt+2))).toBe('😀')
 // Lute 4 exposes a BOM-prefixed first line as a paragraph; a lexical
 // hash alone cannot turn that unrecognized source into a target heading.
 const raw='\ufeff## Not parsed\r\n\r\n### Real\r\n';expect(apply(raw,'promote').text).toBe(raw.replace('### Real','## Real'))
})
it('Setext proof permits exact adjacent insert/remove at EOF, preserving emoji, terminal literal hash, anchor and line endings',()=>{
 const title='😀 Name #',source=title+'\r\n---',r=apply(source,'demote');expect(r.text).toBe('### '+title+' #');expect(r.text.slice(r.mapPosition(0),r.mapPosition(title.length))).toBe(title);expect(r.directAtx).toBe(false)
 const md='Name 😀 {id}\r\n---  \r\n\r\nTail\r\n';expect(apply(md,'demote').text).toBe('### Name 😀 {id}\r\n\r\nTail\r\n')
 const quote='> Title {quoted}\r\n> ===\r\n';expect(apply(quote,'demote').text).toBe(quote) // Lute treats it as a quoted paragraph
 const nested='- Title {nested}\n  ---\n';expect(apply(nested,'promote').text).toBe('- Title {nested}\n  ===\n')
 const multiline='## Untouched\n\nFirst\nSecond\n---\n';expect(()=>apply(multiline,'demote')).toThrow(/\u539f\u6587/)
})
it('retains author closing hashes, tabs, all level boundaries and old parser count/accepted baseline proof',()=>{
 const source='##\tA ###  \n\n###### B\n',cache={};let calls=0,parse=s=>{calls++;return render(s)}
 const snap=createSourceSnapshot(source,{docId:'fixture',epoch:1,sourceRevision:12});const result=changeHeadingLevels(source,source,'promote',parse,cache,snap)
 expect(result.text).toBe('#\tA ###  \n\n##### B\n');expect(calls).toBe(3);expect(result.sourceSnapshot).toBe(snap)
 calls=0;expect(changeHeadingLevels(result.text,source,'reset',parse,cache).text).toBe(source);expect(calls).toBe(3)
 calls=0;const newDialect=createSourceSnapshot(result.text,{dialect:'different-pinned-options'});expect(changeHeadingLevels(result.text,source,'reset',parse,cache,newDialect).text).toBe(source);expect(calls).toBe(5)
 const high='###### End\n',low='# Start\n';expect(apply(high,'demote').changed).toBe(0);expect(apply(low,'promote').changed).toBe(0)
})