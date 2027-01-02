import type {BlockModel} from './block-model'
import {blockWitnesses,sameBlockAst} from './block-model'
import type {BlockPlan} from './block-transaction'
import {verifyPlainParagraphSelection,type SelectionWitness} from './history-selection'

type ExactSelection=Extract<SelectionWitness,{kind:'source'}>
type Move=Extract<BlockPlan,{kind:'edit'}>
export type WholeGroup=Readonly<{model:BlockModel;first:number;last:number;selection:ExactSelection}>
const verifiedGroups=new WeakSet<WholeGroup>()
// Independent of the DOM gesture: a caller still needs the fresh owner,
// source-to-DOM proof and the original grip inside the selected root run.
export function plainWholeGroup(model:BlockModel,selection:SelectionWitness,gripped:number):WholeGroup|undefined{
 if(selection.kind!=='source'||selection.mode==='sv'||selection.anchor===selection.focus||
    !Number.isSafeInteger(gripped))return
 const nodes=blockWitnesses(model),{source,blocks}=model
 if(!nodes||nodes.length!==blocks.length||source.includes('\r')||!blocks.length)return
 const from=Math.min(selection.anchor,selection.focus),to=Math.max(selection.anchor,selection.focus)
 const first=blocks.findIndex(b=>b.start===from),last=blocks.findIndex(b=>b.end===to)
 // Require complete endpoints, a contiguous run and the actual pressed root.
 // No expansion of partial text, structured blocks or sparse selections.
 if(first<0||last<=first||last-first+1>32||gripped<first||gripped>last)return
 let end=0
 for(let i=0;i<blocks.length;i++){
  const b=blocks[i],raw=source.slice(b.start,b.end)
  if(b.type!=='NodeParagraph'||b.protected||!b.movable||b.start!==(i?end+2:0)||
     i&&source.slice(end,b.start)!=='\n\n'||!raw||raw.includes('\n')||
     !sameBlockAst(nodes[i],{Type:'NodeParagraph',Children:[{Type:'NodeText',Data:raw}]}))return
  end=b.end
 }
 if(!/^\n*$/.test(source.slice(end)))return
 const group=Object.freeze({model,first,last,selection:Object.freeze({...selection})})
 verifiedGroups.add(group);return group
}

// Translate the already-proved whole-block transaction's positional group
// into an exact directional history witness. Never search by visible text:
// identical paragraphs must keep their distinct ordered source addresses.
export function wholeGroupMoveProof(model:BlockModel,group:WholeGroup,plan:Move){
 if(!verifiedGroups.has(group)||group.model!==model||plan.operation!=='move'||plan.baseText!==model.source||plan.baseRevision!==model.revision||
    !plan.selection||plan.expectedText!==model.source.slice(0,plan.start)+plan.replacement+model.source.slice(plan.end))return
 const {first,last,selection}=group,at=plan.selection.first,count=last-first+1
 if(!Number.isSafeInteger(at)||at<0||at===first||at+count>model.blocks.length||plan.selection.last!==at+count-1)return
 const blocks=model.blocks.map(b=>model.source.slice(b.start,b.end))
 const moved=blocks.splice(first,count)
 blocks.splice(at,0,...moved)
 const tail=model.source.slice(model.blocks.at(-1)!.end)
 if(plan.expectedText!==blocks.join('\n\n')+tail)return
 const from=blocks.slice(0,at).reduce((n,x)=>n+x.length+2,0),to=from+moved.join('\n\n').length
 const backward=selection.anchor>selection.focus
 const next:ExactSelection={kind:'source',mode:selection.mode,anchor:backward?to:from,focus:backward?from:to}
 return {kind:'whole-blocks' as const,before:selection,after:next,verify:(pane:HTMLElement,after:boolean,apply:boolean)=>
  verifyPlainParagraphSelection(pane,after?plan.expectedText:model.source,after?next:selection,apply)}
}
