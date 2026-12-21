import {auditStates,cellKey,drawerNA,sidebarNA} from './control-audit-runner.mjs'

export function drift(row){
  return (Array.isArray(row.interactions)?row.interactions:[]).reduce((count,entry)=>{
    const base=new Map((entry?.base||[]).map(item=>[item.id,item.rect]))
    return count+Object.values(entry?.readings||{}).flat()
      .filter(([id,rect])=>base.get(id)?.some((v,k)=>Math.abs(v-rect[k])>1)).length
  },0)
}

export function buildSignature(j){
  return typeof j?.editorSHA==='string'&&j.editorSHA.length&&Array.isArray(j.assets)&&j.assets.length&&
    j.assets.every(a=>typeof a==='string'&&a.length)?
    JSON.stringify([j.assets,j.editorSHA]):null
}

// Initial catalog loading intentionally has no interactive controls. Its
// visible status text is the measurement, not an exemption from evidence.
function hasLoadingStatus(row){
  if(row.state!=='loading'||row.frames.length!==1||row.frames[0].depth!==0)return false
  const {win,text}=row.frames[0]
  if(!Array.isArray(win)||win.length!==2||!win.every(n=>Number.isFinite(n)&&n>0)||!Array.isArray(text))return false
  return text.some(item=>{
    if(item?.value!=='正在读取文档目录…'||item.overflow!==false||!Array.isArray(item.range)||
       item.range.length!==4||!item.range.every(Number.isFinite))return false
    const [x,y,w,h]=item.range
    return w>0&&h>0&&x>=-1&&y>=-1&&x+w<=win[0]+1&&y+h<=win[1]+1
  })
}


export function inspectReportCell(cell,group,j,rows,hasScreenshot){
  const extra=group.startsWith('extra-'), expected=auditStates(extra), global=[], map=Object.create(null), stateIssues=Object.create(null)
  if(j?.key!==cellKey(cell)||j?.zoom!==cell.z||j?.physical?.[0]!==cell.w||j?.physical?.[1]!==cell.h)
    global.push('格位、视口或缩放记录不匹配')
  if(!buildSignature(j))global.push('缺少构建标识')
  if(!Array.isArray(j?.errors)||!Array.isArray(j?.blocked))
    global.push('缺少执行日志')
  else{
    if(j.errors.length)global.push('执行错误 '+j.errors.length+' 项')
    if(group.endsWith('after')&&j.blocked.length)global.push('阻止外部请求 '+j.blocked.length+' 项')
  }
  const recorded=Array.isArray(rows)?rows.map(row=>row?.state):[]
  if(!recorded.length||new Set(recorded).size!==recorded.length||recorded.some(s=>!expected.includes(s))||
     !Array.isArray(j?.states)||j.states.length!==recorded.length||j.states.some((s,i)=>s!==recorded[i]))
    global.push('状态记录为空、不一致或重复')
  for(const row of Array.isArray(rows)?rows:[]){
    if(!expected.includes(row?.state))continue
    const {state}=row
    if(!Array.isArray(row.frames)||!row.frames.length||row.frames.some(f=>!Array.isArray(f?.controls)||!Array.isArray(f?.issues))){
      stateIssues[state]='缺少有效 DOM 量测'
      continue
    }
    map[state]=row
    if(!row.frames.some(f=>f.controls.length)&&!hasLoadingStatus(row))stateIssues[state]='量测未命中任何控件'
    else if(!Array.isArray(row.interactions))stateIssues[state]='缺少交互量测记录'
    else if(row.interactions.some(i=>!i||i.error))stateIssues[state]='交互量测失败'
    else if(row.frames.some(f=>f.issues.length)||drift(row))stateIssues[state]='几何量测不通过'
    else if(row.shot!==state+'.png'||!hasScreenshot(row.shot))stateIssues[state]='缺少对应截图'
  }
  return {j,map,global,stateIssues}
}

export function reportVerdict(evidence,cell,group,state,buildProblem=''){
  if(!evidence)return {value:'未测',reason:'没有运行记录'}
  const {j,map,global=[],stateIssues={}}=evidence
  if(stateIssues[state])return {value:'有问题',reason:stateIssues[state]}
  const reason=[buildProblem,...global].filter(Boolean).join('；')
  if(reason)return {value:'未测',reason}
  if(map[state])return {value:'通过',reason:''}
  const narrow=cell.w*100/cell.z<=799,extra=group.startsWith('extra-')
  const allowed=extra?(narrow&&['sidebar-max','sidebar-min'].includes(state)?sidebarNA:null):
    (!narrow&&state==='drawer'?drawerNA:null)
  const miss=j?.missing?.[state]
  return allowed&&miss===allowed?{value:'—',reason:allowed}:{value:'未测',reason:typeof miss==='string'&&miss||'没有对应状态记录'}
}

export function reportProvenance(groups,expectedAfter=null){
  const collect=phases=>[...new Set(phases.flatMap(phase=>Object.values(groups[phase]||{})
    .map(cell=>buildSignature(cell.j)).filter(Boolean)))]
  const before=collect(['before','extra-before']),after=collect(['after','extra-after'])
  return {
    before,after,
    beforeProblem:before.length>1?'主矩阵与扩展基线混用了不同构建':'',
    afterProblem:after.length>1?'主矩阵与扩展复测混用了不同构建':
      expectedAfter&&after.some(sig=>sig!==expectedAfter)?'保存的复测证据不属于指定候选构建':'',
  }
}
