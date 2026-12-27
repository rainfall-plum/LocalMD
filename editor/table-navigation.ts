import type {CommandDecision} from './edit-command'

type TabKey=Pick<KeyboardEvent,'shiftKey'|'ctrlKey'|'metaKey'|'altKey'|'isComposing'|'keyCode'>
type TableTabPlan=Readonly<{action:'select';cell:Element}|{action:'append';table:HTMLTableElement;alignment:readonly (string|null)[]}>

/** Decision for Vditor's existing fixTable Tab branch, not a global dispatcher. */
export function decideTableTab(cell:HTMLElement,range:Range,event:TabKey):CommandDecision<TableTabPlan>{
  const row=cell.parentElement,section=row?.parentElement
  if(!row||!section)return {kind:'unsupported',owner:'table',reason:'missing-table-row',consume:true}
  // The old owner traverses siblings and the adjacent header/body section.
  // Keep Shift+Tab's first-cell boundary and all navigation independent of
  // the final-cell mutation guard. Never enumerate unrelated tables.
  let target=event.shiftKey?cell.previousElementSibling:cell.nextElementSibling
  if(!target){
    if(event.shiftKey){
      if(row.previousElementSibling)target=row.previousElementSibling.lastElementChild
      else if(section.tagName==='TBODY')target=section.previousElementSibling?.lastElementChild?.lastElementChild??null
    }else{
      if(row.nextElementSibling)target=row.nextElementSibling.firstElementChild
      else if(section.tagName==='THEAD')target=section.nextElementSibling?.firstElementChild?.firstElementChild??null
    }
  }
  if(target)return {kind:'navigation',owner:'table',command:event.shiftKey?'table.previousCell':'table.nextCell',plan:{action:'select',cell:target},consume:true}
  if(event.shiftKey)return {kind:'noOp',owner:'table',reason:'first-cell',consume:true}
  // Exact previous final-Tab guard: never add a row from an outside
  // selection, modified keystroke, composing event, or read-only cell.
  if(event.altKey||event.ctrlKey||event.metaKey||event.isComposing||event.keyCode===229||!cell.isContentEditable||!cell.contains(range.endContainer))
    return {kind:'rejected',owner:'table',reason:'final-cell-not-editable-selection',consume:true}
  const table=cell.closest('table'),header=table?.rows[0]
  if(!table||!header?.cells.length)return {kind:'unsupported',owner:'table',reason:'missing-table-header',consume:true}
  return {kind:'mutation',owner:'table',command:'table.appendRow',plan:{action:'append',table,alignment:Array.from(header.cells,c=>c.getAttribute('align'))},consume:true}
}

/** The existing owner still controls visible selection and render/undo ordering. */
export function applyTableTab(plan:TableTabPlan):Element {
  if(plan.action==='select')return plan.cell
  const {table,alignment}=plan
  const row=(table.tBodies[0]||table.createTBody()).insertRow()
  for(const align of alignment){
    const cell=row.insertCell()
    if(align)cell.setAttribute('align',align)
    cell.textContent=' '
  }
  return row.cells[0]
}
