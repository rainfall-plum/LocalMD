import type {OlStyle} from './nested-markers'
import {inspectSourceList} from './source-list-indent'
// Read-only evidence from the same compact-list scan used by the SV Tab planner.
// Ranges are UTF-16 half-open source offsets, not persistent document node IDs.
import {editCapability,sourceSelection} from './edit-context'
import type {ContextKind,EditContext,EditGuards,EditSelection,EventOwner,SelectionDirection,SourceRange} from './edit-context'
export type {SourceRange} from './edit-context'
export type SourceListItemEvidence={
  range:SourceRange;markerRange:SourceRange;textRange:SourceRange;marker:string
  parentRanges:readonly SourceRange[];taskMarker:'checked'|'unchecked'|null
  plainText:boolean
}
export type SourceListPlan={from:number;to:number;insert:string;start:number;end:number}
export type SourceListReason='notList'|'structuralBoundary'|'plan'|'looseOrAmbiguous'|'overBudget'|'overBudgetUnverified'|'unsupported'
export type SourceListInspection={
  // undefined delegates to native source editing; null is a handled list
  // boundary (including a locally recognized or explicitly protected list-like row over budget).
  reason:SourceListReason;plan:SourceListPlan|null|undefined
  items?:{first:SourceListItemEvidence;last:SourceListItemEvidence;effectiveEnd:number;witness:'compact'|'lute';quoteDepth:number}
}
// Caller-owned event and revision evidence. A pure source probe has no event
// target, no edit permission, and no proven revision.
export type SourceContextMeta={
  owner:EventOwner;guards:EditGuards;editable:boolean;docId?:string;sourceRevision?:number;epoch?:number
}
export type SourceEditContext=EditContext & SourceListInspection & {selection:Extract<EditSelection,{kind:'source'}>}

// Structural membership does not imply the caret is outside inline syntax.
// Only positively recognized plain text/task-label positions get a specific kind.
function kind(item:SourceListItemEvidence,offset:number):ContextKind{
  if(!item.plainText||offset<item.textRange.start||offset>item.textRange.end)return 'unknown'
  return item.taskMarker?'task':item.parentRanges.length?'listChild':'listMain'
}
export function sourceListContext(inspection:SourceListInspection,start:number,end:number,direction:SelectionDirection,meta?:SourceContextMeta):SourceEditContext{
  const selection=sourceSelection(start,end,direction)
  const evidence=inspection.items
  // If the actual focus is at the next line or in a syntax marker, don't
  // claim that it is inside the previous effective selected item's content.
  const first=evidence?kind(evidence.first,start):'unknown'
  const last=evidence?kind(evidence.last,end):'unknown'
  const resolved=first===last?first:'unknown'
  const owner=meta?.owner??'outside',guards=meta?.guards??{}
  // The compact scanner verifies local ancestry, not the semantic kind of
  // an ancestor. Keep the exact parent ranges in items and unknown kinds here.
  const ancestors:ContextKind[]=evidence?.first.parentRanges.map(()=> 'unknown')??[]
  for(let depth=0;depth<(evidence?.quoteDepth??0);depth++)ancestors.push('quote')
  return {mode:'sv',kind:resolved,startKind:first,endKind:last,ancestors,owner,guards,
    capability:meta?editCapability(owner,guards,meta.editable):'unknown',protectedSelection:'unknown',
    docId:meta?.docId,sourceRevision:meta?.sourceRevision,epoch:meta?.epoch,
    confidence:resolved==='unknown'?((inspection.reason==='overBudget'||inspection.reason==='overBudgetUnverified')?'overBudget':inspection.reason==='notList'||inspection.reason==='unsupported'?'unsupported':'ambiguous'):'exact',
    range:evidence&&resolved!=='unknown'&&evidence.first.range.start===evidence.last.range.start?evidence.first.range:null,
    selection,...inspection}
}

export function readSourceEditContext(text:string,start:number,end:number,direction:SelectionDirection,outdent:boolean,render?:(source:string)=>string,meta?:SourceContextMeta,style?:OlStyle):SourceEditContext{
  return sourceListContext(inspectSourceList(text,start,end,outdent,render,style),start,end,direction,meta)
}
