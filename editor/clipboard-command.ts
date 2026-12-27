// The existing clipboard owner resolves a plan for this synchronous event.
// A plan must never be stored across a mode switch, an upload, or an await.
export type ClipboardMutation<T>=Readonly<{
  pane:HTMLElement;selection:Selection;anchor:Node|null;focus:Node|null;anchorOffset:number;focusOffset:number
  start:Node;end:Node;startOffset:number;endOffset:number;perform:()=>T
}>
export function clipboardMutation<T>(pane:HTMLElement,selection:Selection,range:Range,perform:()=>T):ClipboardMutation<T>{
  return {pane,selection,anchor:selection.anchorNode,focus:selection.focusNode,anchorOffset:selection.anchorOffset,focusOffset:selection.focusOffset,
    start:range.startContainer,end:range.endContainer,startOffset:range.startOffset,endOffset:range.endOffset,perform}
}
const executed=new WeakSet<object>()
export function executeClipboardMutation<T>(plan:ClipboardMutation<T>):{kind:'completed';value:T}|{kind:'stale'}{
  const {pane,selection}=plan
  if(executed.has(plan)||!pane.isConnected||!pane.isContentEditable||
      pane.ownerDocument.getSelection()!==selection||selection.rangeCount!==1||
      selection.anchorNode!==plan.anchor||selection.anchorOffset!==plan.anchorOffset||
      selection.focusNode!==plan.focus||selection.focusOffset!==plan.focusOffset||
      !pane.contains(plan.start)||!pane.contains(plan.end))return {kind:'stale'}
  const range=selection.getRangeAt(0)
  if(range.startContainer!==plan.start||range.endContainer!==plan.end||
     range.startOffset!==plan.startOffset||range.endOffset!==plan.endOffset)return {kind:'stale'}
  executed.add(plan)
  return {kind:'completed',value:plan.perform()}
}
