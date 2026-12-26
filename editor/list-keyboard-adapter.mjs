// Vditor copies nested LI.outerHTML recursively on outdent and reconstructs a
// selected task from its full suffix. Adapt just those paths in the pinned build.
export function adaptListKeys(source) {
  const first=source.indexOf('export const listIndent ='), after=source.indexOf('export const setTableAlign =',first)
  if(first<0 || after<0 || !source.slice(first,after).includes('liParentElement.querySelectorAll("li")'))
    throw new Error('Vditor list move implementation changed')
  source='import {moveListSelection,softListBreak} from "localmd:list-keyboard";\n'+source.slice(0,first)+`
const localListMove=(vditor: IVditor, range: Range, outdent: boolean) => {
    const action=moveListSelection(range,outdent);
    if(action==="move"){ execAfterRender(vditor); highlightToolbar(vditor); }
    return action;
};
export const listIndent=(vditor: IVditor, _li: HTMLElement, range: Range) => localListMove(vditor,range,false);
export const listOutdent=(vditor: IVditor, _li: HTMLElement, range: Range, _parent: HTMLElement) => localListMove(vditor,range,true);

`+source.slice(after)
  const start=source.indexOf('        if (!isCtrl(event) && !event.altKey && event.key === "Tab") {',source.indexOf('export const fixList ='))
  const end=source.indexOf('\n    }\n    return false;',start)
  if(start<0 || end<0 || !source.slice(start,end).includes('listOutdent(vditor, liElement, range, liElement.parentElement)'))
    throw new Error('Vditor list Tab handler changed')
  source=source.slice(0,start)+`        if (event.key === "Enter" && event.shiftKey && !event.isComposing && event.keyCode !== 229 && !event.ctrlKey && !event.metaKey && !event.altKey && softListBreak(range)) {
            execAfterRender(vditor);event.preventDefault();return true;
        }
        if (event.key === "Tab" && !event.isComposing && event.keyCode !== 229 && !event.ctrlKey && !event.metaKey && !event.altKey) {
            if (localListMove(vditor,range,event.shiftKey)!=="other"){ event.preventDefault(); return true; }
        }`+source.slice(end)
  const nested='listOutdent(vditor, taskItemElement, range, topListElement);'
  if(source.split(nested).length!==2)throw new Error('Vditor empty task exit changed')
  // This Enter path already notifies Vditor after its surrounding branch.
  source=source.replace(nested,'moveListSelection(range, true);')
  const split='                range.setEndAfter(taskItemElement.lastChild);'
  if(source.split(split).length!==2)throw new Error('Vditor task Enter handler changed')
  return source.replace(split,`                if (!range.collapsed) {
                    const endItem=hasClosestByMatchTag(range.endContainer,"LI");
                    if (endItem!==taskItemElement || range.cloneContents().querySelector("input,li,ol,ul,pre,table")) return false;
                    range.deleteContents();
                }
`+split)
}
