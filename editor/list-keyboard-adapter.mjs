// Vditor copies nested LI.outerHTML recursively on outdent and reconstructs a
// selected task from its full suffix. Adapt just those paths in the pinned build.
export function adaptListKeys(source, {edit, expect}) {
  expect(source, 'export const listIndent ='); expect(source, 'export const setTableAlign =')
  const first=source.indexOf('export const listIndent ='), after=source.indexOf('export const setTableAlign =',first)
  if(first<0 || after<0 || !source.slice(first,after).includes('liParentElement.querySelectorAll("li")'))
    throw new Error('Vditor list move implementation changed')
  source='import {planListSelection,executeListPlan,decisionConsumes,moveListSelection,planContinuationBreak,planSoftListBreak,executeSoftListBreak,splitNestedLabel,deleteListBoundary} from "localmd:list-keyboard";\n'+source.slice(0,first)+`
// A collapsed native undo bookmark can split a Text node in the same list
// label. Recheck the exact local text and logical UTF-16 point, never a guessed
// DOM path or a flattened nested subtree. Noncollapsed native snapshotting
// already leaves both original live endpoints untouched.
const localListCaret=(item:Element,node:Node,offset:number)=>{
    const label=node instanceof Element?node:node.parentElement;
    if(!label||label!==item&&!(label.tagName==="P"&&label.parentElement===item))return;
    let text="",at:number|undefined,index=0,checkbox:Element|undefined;
    for(const part of label.childNodes){
        if(index>256)return;
        if(node===label&&offset===index)at=text.length;
        if(part instanceof Text){
            if(text.length+part.length>8192)return;
            if(part===node){if(offset<0||offset>part.length)return;at=text.length+offset;}
            text+=part.data;
        }else if(part instanceof Element&&part.matches("wbr")&&!part.attributes.length){
            if(part===node)return;
        }else if(index===0&&part instanceof Element&&part.matches("input[type=checkbox]")){
            if(part===node)return;checkbox=part;
        }else if(label===item&&part instanceof Element&&part.matches("ul,ol"))break;
        else return;
        index++;
    }
    if(node===label&&offset===index)at=text.length;
    if(at===undefined)return;
    return {label,text,at,checkbox};
};
const staleListMove=()=>({kind:"rejected",owner:"list",reason:"stale-list-plan",consume:true} as const);
const localListMove=(vditor: IVditor, range: Range, outdent: boolean, historyTab=false) => {
    let decision=planListSelection(range,outdent);
    if(decision.kind!=="mutation")return decision;
    // Only the original fixList Tab owner can opt into this history boundary.
    // The toolbar listIndent/listOutdent and empty-task Enter paths stay native.
    const hook=historyTab?window.localListHistoryTab:undefined;
    if(!hook||typeof hook.before!=="function"||typeof hook.after!=="function"){
        if(!executeListPlan(decision.plan))return staleListMove();
        execAfterRender(vditor); highlightToolbar(vditor);
        return decision;
    }
    const first=decision.plan,collapsed=range.collapsed,
        point=collapsed?localListCaret(first.first,first.anchorNode,first.anchorOffset):undefined;
    let token:object|undefined,completed=false;
    try{
        try{token=hook.before(vditor,outdent);}catch(error){console.error("LocalMD list history hook failed",error);return staleListMove();}
        // Settling a real pending prior snapshot can move the live DOM Range
        // around its bookmark. Rebuild the plan after the hook, even if it
        // declined to supply a history token. Require the same owner/items
        // and selection, or consume the stale command without any write.
        const selection=window.getSelection();
        if(!selection||selection.rangeCount!==1)return staleListMove();
        const liveRange=selection.getRangeAt(0),replanned=planListSelection(liveRange,outdent);
        if(replanned.kind!=="mutation"||liveRange.collapsed!==collapsed)return staleListMove();
        const fresh=replanned.plan;
        if(fresh.first!==first.first||fresh.last!==first.last||fresh.list!==first.list||fresh.owner!==first.owner||fresh.next!==first.next||fresh.selection!==first.selection)return staleListMove();
        const same=fresh.anchorNode===first.anchorNode&&fresh.anchorOffset===first.anchorOffset&&fresh.focusNode===first.focusNode&&fresh.focusOffset===first.focusOffset;
        if(!same){
            const now=collapsed?localListCaret(fresh.first,fresh.anchorNode,fresh.anchorOffset):undefined;
            if(!point||!now||now.label!==point.label||now.text!==point.text||now.at!==point.at||now.checkbox!==point.checkbox)return staleListMove();
        }
        decision=replanned;
        if(!executeListPlan(fresh))return staleListMove();
        execAfterRender(vditor); highlightToolbar(vditor);
        completed=true;
        return decision;
    }finally{
        // The owner may seal its one already-scheduled native snapshot and
        // observe the existing after-render source flush. Never render/flush
        // here a second time. Failure only retires the tag.
        if(token)try{hook.after(vditor,token,outdent,completed);}catch(error){console.error("LocalMD list history hook failed",error);}
    }
};
export const listIndent=(vditor: IVditor, _li: HTMLElement, range: Range) => localListMove(vditor,range,false);
export const listOutdent=(vditor: IVditor, _li: HTMLElement, range: Range, _parent: HTMLElement) => localListMove(vditor,range,true);

`+source.slice(after)
  expect(source, 'export const fixList =')
  expect(source.slice(source.indexOf('export const fixList =')), '        if (!isCtrl(event) && !event.altKey && event.key === "Tab") {')
  const listHead=source.indexOf('    if (liElement) {',source.indexOf('export const fixList ='))
  if(listHead<0)throw new Error('Vditor list entry changed')
  const cursor=listHead+'    if (liElement) {'.length
  source=source.slice(0,cursor)+`
        if ((event.key==="Backspace"||event.key==="Delete")&&!event.isComposing&&event.keyCode!==229&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&
            deleteListBoundary(vditor[vditor.currentMode].element,range,event.key)) {
            execAfterRender(vditor);event.preventDefault();return true;
        }
        if (event.key==="Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && event.keyCode!==229) {
            const continuation=planContinuationBreak(range);
            if(continuation){
                if(continuation())execAfterRender(vditor);
                event.preventDefault();return true;
            }
            if(splitNestedLabel(vditor[vditor.currentMode].element,range)){
                execAfterRender(vditor);event.preventDefault();return true;
            }
        }
`+source.slice(cursor)
  const start=source.indexOf('        if (!isCtrl(event) && !event.altKey && event.key === "Tab") {',source.indexOf('export const fixList ='))
  const end=source.indexOf('\n    }\n    return false;',start)
  expect(source.slice(start,end), 'listOutdent(vditor, liElement, range, liElement.parentElement)')
  if(start<0 || end<0 || !source.slice(start,end).includes('listOutdent(vditor, liElement, range, liElement.parentElement)'))
    throw new Error('Vditor list Tab handler changed')
  source=source.slice(0,start)+`        if (event.key === "Enter" && event.shiftKey && !event.isComposing && event.keyCode !== 229 && !event.ctrlKey && !event.metaKey && !event.altKey) {
            let decision=planSoftListBreak(range);
            if(decision.kind==="mutation"){
                if(executeSoftListBreak(decision.plan))execAfterRender(vditor);
                else decision={kind:"rejected",owner:"list",reason:"stale-soft-break-plan",consume:true};
            }
            if(decisionConsumes(decision)){event.preventDefault();return true;}
        }
        if (event.key === "Tab" && !event.isComposing && event.keyCode !== 229 && !event.ctrlKey && !event.metaKey && !event.altKey) {
            const decision=localListMove(vditor,range,event.shiftKey,true);
            if (decisionConsumes(decision)){ event.preventDefault(); return true; }
        }`+source.slice(end)
  const nested='listOutdent(vditor, taskItemElement, range, topListElement);'
  if(source.split(nested).length!==2)throw new Error('Vditor empty task exit changed')
  // This Enter path already notifies Vditor after its surrounding branch.
  source=edit(source).replace(nested,'moveListSelection(range, true);').value
  const split='                range.setEndAfter(taskItemElement.lastChild);'
  if(source.split(split).length!==2)throw new Error('Vditor task Enter handler changed')
  return edit(source).replace(split,`                if (!range.collapsed) {
                    const endItem=hasClosestByMatchTag(range.endContainer,"LI");
                    if (endItem!==taskItemElement || range.cloneContents().querySelector("input,li,ol,ul,pre,table")) return false;
                    range.deleteContents();
                }
`+split).value
}
