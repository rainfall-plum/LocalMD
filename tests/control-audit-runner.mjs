import {once} from 'node:events'

export const sizes = [[1440,900],[1280,800],[1024,768],[768,1024],[390,844]]
export const zooms = [100,125,150]
const baseStates = ['workspace','interaction-hover','interaction-focus','interaction-down','menu','settings','info','shortcuts','images','preview','history-empty','mode-wysiwyg','mode-ir','mode-sv','editor-headings','read-mode','drawer','search','many-tabs','saving','history-full','conflict-banner','conflict-dialog','merge','close-dirty','readonly','takeover','drafts','toast','empty','loading','error','one-doc']
const extraStates = ['full-wysiwyg','full-ir','full-sv','outline','sidebar-max','sidebar-min','search-empty','reader-exit','watch-warning']
export const auditStates = extra => extra ? extraStates : baseStates
export const drawerNA = '不适用：CSS 视口大于 799px，使用常驻侧栏'
export const sidebarNA = '不适用：抽屉宽度由视口决定'
export const cellKey = ({w,h,z}) => w+'x'+h+'-z'+z
export const auditAssets = html => [...html.matchAll(/(?:src|href)="([^"\s]+\.(?:js|css))"/g)].map(m=>m[1])

export function auditCells(zoomArg,widthArg){
  const selectedZooms=zoomArg===undefined?zooms:[Number(zoomArg)]
  const requested=widthArg?.split(',').map(s=>Number(s))
  if(selectedZooms.some(z=>!zooms.includes(z)))throw Error('Unsupported audit zoom; use 100, 125, or 150.')
  if(requested?.some(w=>!sizes.some(([valid])=>w===valid)))throw Error('Unsupported audit width; use 1440, 1280, 1024, 768, or 390.')
  const cells=selectedZooms.flatMap(z=>sizes.filter(([w])=>!requested||requested.includes(w)).map(([w,h])=>({w,h,z})))
  if(!cells.length)throw Error('No audit cells selected.')
  return cells
}

export function auditProblems({cell,phase,extra,index,rows}){
  const {w,h,z}=cell,expected=auditStates(extra),problems=[]
  if(index.key!==cellKey(cell)||index.zoom!==z||index.physical?.[0]!==w||index.physical?.[1]!==h)problems.push('mismatched cell metadata')
  const recorded=rows.map(r=>r.state),observed=new Set(recorded)
  if(!recorded.length||observed.size!==recorded.length||!Array.isArray(index.states)||index.states.length!==recorded.length||
     index.states.some((s,i)=>s!==recorded[i])||recorded.some(s=>!expected.includes(s)))problems.push('invalid state evidence')
  const narrow=w*100/z<=799
  for(const state of expected){
    if(observed.has(state))continue
    const reason=index.missing?.[state]
    const expectedSkip=extra?(narrow&&['sidebar-max','sidebar-min'].includes(state)?sidebarNA:null):(!narrow&&state==='drawer'?drawerNA:null)
    if(!expectedSkip||reason!==expectedSkip)problems.push('unmeasured: '+state)
  }
  if(index.errors.length)problems.push('execution errors: '+index.errors.length)
  if(phase==='after'&&index.blocked.length)problems.push('blocked external requests: '+index.blocked.length)
  for(const row of rows){
    if(!row.frames.length||row.interactions?.some(i=>i.error))problems.push('measurement error: '+row.state)
    if(phase!=='after')continue
    if(row.frames.some(f=>f.issues.length))problems.push('layout issue: '+row.state)
    for(const i of row.interactions||[]){
      const base=new Map((i.base||[]).map(b=>[b.id,b.rect]))
      if(Object.values(i.readings||{}).flat().some(([id,rect])=>base.get(id)?.some((n,k)=>Math.abs(n-rect[k])>1)))
        problems.push('interaction layout shift: '+row.state)
    }
  }
  return problems
}

export async function readChildOutcome(child){
  const [code,signal]=await once(child,'close') // also rejects a spawn error
  return {code,signal}
}

export async function runAuditJob(job,launch,check,onFailure){
  for(let trial=1;trial<=2;trial++){
    try {
      const {code,signal}=await launch(job,trial)
      if(code!==0||signal!==null)throw Error('child exited: '+(signal??code))
      if(!check(job))throw Error('missing or failing evidence')
      return true
    }catch(e){onFailure(e,trial)}
  }
  return false
}

export async function cleanupAudit(steps){
  const errors=[]
  for(const [name,close] of steps){
    try{await close()}catch(e){errors.push('cleanup '+name+': '+e.message)}
  }
  return errors
}

export async function stopAuditChild(child,timeoutMs=3000){
  if(!child?.pid||child.exitCode!==null||child.signalCode!==null)return
  let timer
  const exited=once(child,'exit')
  try{
    child.kill()
    await Promise.race([exited,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('fixture process did not exit')),timeoutMs)})])
  }finally{clearTimeout(timer)}
}
