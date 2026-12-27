import {beforeAll,describe,expect,it,vi} from 'vitest'
import {createRequire} from 'node:module'
import {readSourceEditContext} from '../editor/edit-context-source'
import {decideSourceIndent,indentSourceArea} from '../editor/code-indent'
import {decisionConsumes} from '../editor/edit-command'
const req=createRequire(import.meta.url)
let lute,render
beforeAll(()=>{req('../node_modules/vditor/dist/js/lute/lute.min.js');lute=globalThis.Lute.New();render=s=>lute.RenderJSON(s)})
const bound=131072,prose='Plain prose.\n\n'.repeat(11000),tail='plain prose\n\n'.repeat(11000),closed='\x60\x60\x60js\nx\n\x60\x60\x60\n\n- A\n- BETA\n\n'
const long=prose+'- Parent\n- '+('Alpha row\n- ').repeat(6000)+'Target\n'
function inspect(source,token,probe=vi.fn(render)){
 const at=source.lastIndexOf(token)+token.length,ctx=readSourceEditContext(source,at,at,'none',false,probe)
 return {at,ctx,decision:decideSourceIndent(source,ctx,false),probe}
}
function apply(source,p){return source.slice(0,p.from)+p.insert+source.slice(p.to)}
describe('S3 source budget ownership is separate from ordinary literal Tab',()=>{
 it('consumes an unverified far oversized list rather than writing a literal tab',()=>{
   const {at,ctx,decision,probe}=inspect(long,'Tar')
   expect(at).toBeGreaterThan(bound);expect(long.length).toBe(226018)
   expect(ctx).toMatchObject({reason:'overBudgetUnverified',plan:null,confidence:'overBudget',kind:'unknown'})
   expect(decision).toEqual({kind:'unsupported',owner:'protection',reason:'overBudgetUnverified',consume:true})
   expect(decisionConsumes(decision)).toBe(true);expect(probe).not.toHaveBeenCalled()
   const area={value:long,selectionStart:at,selectionEnd:at,selectionDirection:'none',readOnly:false,disabled:false,setRangeText:vi.fn(),setSelectionRange:vi.fn()}
   expect(indentSourceArea(area,false,probe)).toBe(false)
   expect(area.value).toBe(long);expect(area.setRangeText).not.toHaveBeenCalled();expect(area.setSelectionRange).not.toHaveBeenCalled();expect(probe).not.toHaveBeenCalled()
 })
 it('uses one tiny bounded Lute witness after a closed fence in a >128KiB document',()=>{
   const source=closed+tail,{ctx,decision,probe}=inspect(source,'BE')
   expect(source.length).toBeGreaterThan(bound);expect(ctx.reason).toBe('plan')
   expect(ctx.items.witness).toBe('lute');expect(decision.kind).toBe('mutation')
   expect(decision.owner).toBe('list')
   expect(apply(source,decision.plan)).toBe(source.replace('- BETA','  - BETA'))
   expect(probe).toHaveBeenCalledTimes(1)
   expect(probe.mock.calls[0][0].length).toBeLessThan(100)
   const output=lute.Md2HTML(apply(source,decision.plan).slice(0,closed.length+2))
   expect(output).toContain('<li>A\n<ul>\n<li>BETA</li>')
 })
 it('includes the temporary token in the exact 128KiB witness budget',()=>{
   const source=closed+'x'.repeat(bound-closed.length-1),{ctx,probe}=inspect(source,'BE')
   expect(source.length).toBe(bound-1);expect(ctx.reason).toBe('plan');expect(probe).toHaveBeenCalledTimes(1)
   expect(probe.mock.calls[0][0].length).toBeLessThan(100)
 })
 it('preserves real open-fence code Tab with a bounded witness and a giant unrelated tail',()=>{
   const source='~~~md\n\n- A\n- BETA\n\n~~~\n\n'+tail,{ctx,decision,probe}=inspect(source,'BE')
   expect(ctx.plan).toBeUndefined();expect(decision).toMatchObject({kind:'mutation',owner:'source',plan:{insert:'\t'}})
   expect(apply(source,decision.plan)).toBe(source.replace('BETA','BE\tTA'));expect(probe).toHaveBeenCalledTimes(1)
   expect(probe.mock.calls[0][0].length).toBeLessThan(100)
 })
 it('proves real early large fenced and indented code without increasing the parse budget',()=>{
   const run=Array.from({length:700},(_,i)=>'- Item'+i+' '+ 'x'.repeat(91)).join('\n')
   const raw='~~~md\n\n'+run+'\n\n~~~',indented=run.split('\n').map(x=>'    '+x).join('\n')
   for(const source of [raw,indented]){
     const {decision,probe}=inspect(source,'Item300')
     expect(decision).toMatchObject({kind:'mutation',owner:'source',plan:{insert:'\t'}})
     expect(apply(source,decision.plan)).toBe(source.replace('Item300','Item300\t'))
     expect(probe).toHaveBeenCalledTimes(1);expect(probe.mock.calls[0][0].length).toBeLessThanOrEqual(bound)
   }
   const clear=inspect(run,'Item300');expect(clear.decision).toMatchObject({kind:'noOp',owner:'list',reason:'overBudget'})
   expect(clear.probe).not.toHaveBeenCalled()
 })
 it('does not speculate on unknown far fence state, but does not disable ordinary text or clear short list edits',()=>{
   const unknown='~~~md\n\n'+prose+'- A\n- BETA\n\n~~~',protectedCtx=inspect(unknown,'BE')
   expect(protectedCtx.ctx).toMatchObject({reason:'overBudgetUnverified',plan:null})
   expect(protectedCtx.decision).toMatchObject({kind:'unsupported',owner:'protection',consume:true});expect(protectedCtx.probe).not.toHaveBeenCalled()
   const ordinary=prose+'Ordinary words.',normal=inspect(ordinary,'Ord')
   expect(normal.decision).toMatchObject({kind:'mutation',owner:'source',plan:{insert:'\t'}})
   expect(normal.probe).not.toHaveBeenCalled()
   const short=prose+'- A\n- BETA',actual=inspect(short,'BE')
   expect(actual.decision).toMatchObject({kind:'mutation',owner:'list'})
   expect(apply(short,actual.decision.plan)).toBe(prose+'- A\n  - BETA');expect(actual.probe).not.toHaveBeenCalled()
 })
 it('never treats a missing or colliding witness as proof of literal source text',()=>{
   const failed=vi.fn(()=>{throw Error('test parser unavailable')})
   const missing=inspect(closed+tail,'BE',failed)
   expect(missing.ctx).toMatchObject({reason:'overBudgetUnverified',plan:null})
   expect(missing.decision).toMatchObject({kind:'unsupported',owner:'protection',consume:true});expect(failed).toHaveBeenCalledTimes(1)
   const duplicate=closed.replace('\x60\x60\x60js\nx','\x60\x60\x60js\nLMDListWitnessX')+tail,collision=inspect(duplicate,'BE')
   expect(collision.ctx).toMatchObject({reason:'overBudgetUnverified',plan:null});expect(collision.probe).not.toHaveBeenCalled()
 })
})
