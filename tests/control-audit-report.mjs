import fs from 'node:fs'
import {gunzipSync} from 'node:zlib'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {auditAssets,auditCells,cellKey,sizes} from './control-audit-runner.mjs'
import {buildSignature,drift,inspectReportCell,reportProvenance,reportVerdict} from './control-audit-report-evidence.mjs'
const project=fileURLToPath(new URL('../',import.meta.url)),out=path.resolve(process.env.LOCALMD_CONTROL_REPORT_DIR||path.join(project,'docs','controls-audit'))
const data={},widths=sizes.map(([w,h])=>w+'x'+h),specs=new Map(auditCells().map(cell=>[cellKey(cell),cell])),cells=[...specs.keys()]
const phases=['before','after'],groups=[...phases,'extra-before','extra-after']
const gz=p=>JSON.parse(gunzipSync(fs.readFileSync(p)))
const showable=(dir,n)=>{try{const f=fs.statSync(path.join(dir,n));return f.isFile()&&f.size>0}catch{return false}}
for(const group of groups){
  data[group]={}
  for(const c of cells){
    const dir=path.join(out,group,c),idx=path.join(dir,'index.json'),geometry=path.join(dir,'geometry.json.gz')
    if(!fs.existsSync(idx)&&!fs.existsSync(geometry))continue
    try{
      data[group][c]=inspectReportCell(specs.get(c),group,JSON.parse(fs.readFileSync(idx,'utf8')),gz(geometry),n=>showable(dir,n))
    }catch{
      data[group][c]={map:{},global:['无法读取索引或几何量测文件']}
    }
  }
}
const staged=process.env.LOCALMD_STAGED_ROOT
const expected=staged?buildSignature({assets:auditAssets(fs.readFileSync(path.join(staged,'dist/web/index.html'),'utf8')),
  editorSHA:fs.readFileSync(path.join(staged,'dist/web/editor.sha256'),'utf8').trim()}):null
if(staged&&!expected)throw Error('无法核对指定候选构建：缺少资源或编辑器标识')
const provenance=reportProvenance(data,expected)
const verdict=(p,c,s)=>reportVerdict(data[p][c],specs.get(c),p,s,p.endsWith('before')?provenance.beforeProblem:provenance.afterProblem)
const classify=(p,c,s)=>verdict(p,c,s).value
const csvLine=values=>values.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')
const csvRow=(p,c,s)=>{
  const shot=data[p][c]?.map[s]?.shot,dir=path.join(out,p,c),{value,reason}=verdict(p,c,s)
  return csvLine([p,...c.split('-z'),s,value,shot===s+'.png'&&showable(dir,shot)?p+'/'+c+'/'+shot:'',reason])
}

const names={workspace:'工作区、长路径与 URL、emoji','interaction-hover':'真实鼠标悬停','interaction-focus':'真实聚焦','interaction-down':'真实按下',menu:'更多菜单、End 滚动至末项',settings:'设置',info:'长路径文档信息',shortcuts:'快捷键说明',images:'文档图片',preview:'图片预览','history-empty':'空版本历史','mode-wysiwyg':'iframe 所见即所得','mode-ir':'iframe 即时渲染','mode-sv':'iframe 分屏预览','editor-headings':'iframe 标题下拉','read-mode':'阅读模式',drawer:'窄屏导航和遮罩',search:'搜索结果','many-tabs':'12 标签、长文件名',saving:'正在保存／禁用','history-full':'有版本历史','conflict-banner':'外部修改通知','conflict-dialog':'外部修改冲突',merge:'手动合并','close-dirty':'关闭未保存文档',readonly:'只读横幅',takeover:'接管编辑权',drafts:'恢复草稿',toast:'新建文件通知',empty:'空目录',loading:'目录加载',error:'目录错误', 'one-doc':'单文档目录'}
const states=Object.keys(names)
let lines=['# LocalMD 控件真机浏览器验收\n','报告口径：通过表示这组构建的 PNG、DOM 与交互量测都存在且可核对，不代表已逐像素人工验收。生成报告不等于验收通过。证据无法核对的格记为未测；有问题也可能是缺图或量测失败，不等同产品缺陷。'];const add=s=>lines.push(s)
add(expected?'已核对指定候选构建标识。':'仅对应记录中的构建包，没有与当前代码或最新构建比对。')
for(const problem of [provenance.beforeProblem,provenance.afterProblem].filter(Boolean))add('**证据构建不可统一：** '+problem+'。这不是浏览器布局缺陷，不能用这些记录认定候选已通过。')
const sm={};for(const p of phases){const cc=Object.values(data[p]),rs=cc.flatMap(v=>Object.values(v.map)),ff=rs.flatMap(r=>r.frames),ii=rs.flatMap(r=>Array.isArray(r.interactions)?r.interactions:[]),ct={通过:0,有问题:0,未测:0,'—':0};for(const c of cells)for(const s of states)ct[classify(p,c,s)]++;
 sm[p]={observed:rs.length,controls:ff.reduce((n,f)=>n+f.controls.length,0),childFrames:ff.filter(f=>f.depth>0).length,pseudo:ii.reduce((n,i)=>n+(i.covered||0),0),eligible:ii.reduce((n,i)=>n+(i.eligible||0),0),modeErrors:ii.filter(i=>i?.error).length,layoutShifts:rs.reduce((n,r)=>n+drift(r),0),pageErrors:cc.reduce((n,v)=>n+(v.j?.errors?.length||0),0),blockedRequests:cc.reduce((n,v)=>n+(v.j?.blocked?.length||0),0),matrix:ct}
 add('\n• '+(p==='before'?'修前':'修后')+'：'+rs.length+' 个页面状态组合，'+ct.通过+' 通过，'+ct.有问题+' 有问题，'+ct.未测+' 未测，'+ct['—']+' 不适用。控件观测 '+sm[p].controls+' 次，子 frame 观测 '+sm[p].childFrames+' 次。交互样式量测 '+sm[p].pseudo+'/'+sm[p].eligible+' 个非禁用控件实例，三种状态中位置/尺寸变化超过 1px：'+sm[p].layoutShifts+'。')}
add('\n## 一、入口与组件清单\n');add('| 界面 | 实际定位 | 文件 |\n|---|---|---|')
for(const row of [['侧栏／树／搜索／抽屉','aside.sidebar、.search input、.heading-label、.file-row、.folder-row、.shade','web/Sidebar.tsx、web/main.tsx、web/layout.css'],['主栏／页签／状态／通知','nav.breadcrumb、.selector button、.tab .icon、.save-state、.banner、.status','web/main.tsx、web/layout.css'],['更多、Toast、空页','.layout-menu [role^=menuitem]、.workspace-toast、.empty','web/LayoutMenu.tsx、web/main.tsx'],['所有用户列出的弹窗','dialog[open]、.panel-footer、.panel-close、.version-list、.gallery-preview、.merge textarea','web/Dialogs.tsx、web/dialogs.css'],['iframe 编辑器、三模式和下拉','.vditor-toolbar__item、[data-type]、.vditor-hint、#lmd-outline-rail','editor/sandbox.ts、editor/sandbox.css、editor/presentation.ts']])add('|'+row.join('|')+'|')
add('\n## 二、修后矩阵\n');add('每格从左至右为浏览器 100%、125%、150%。— 为有效宽度大于 799px 时不适用的窄屏抽屉。修前／修后逐格详表见 matrix.csv。');add('| 页面/状态 |'+widths.join('|')+'|\n|---|'+('---|'.repeat(5)));const csv=['phase,viewport,zoom,state,result,screenshot,reason']
for(const s of states){add('|'+names[s]+'|'+widths.map(w=>[100,125,150].map(z=>classify('after',w+'-z'+z,s)).join('／')).join('|')+'|');for(const p of phases)for(const c of cells)csv.push(csvRow(p,c,s))}
const sourceRows=[
 ['A01','搜索文件输入','input','搜索文件','small','web/layout.css','.search input { min-height:24px','中','扩大实际 input 点击面而非外围装饰。'],
 ['A02','最近修改折叠按钮','button.heading-label','最近修改','small','web/layout.css','button.heading-label','中','同层控件保留位置和字形，只补最小点击高度。'],
 ['A03','深层目录面包屑','button.truncate','','small','web/layout.css','.breadcrumb button { flex:none','高','目录不被压成箭头，长路径可横向查看；小屏分两行。'],
 ['A04','关闭标签','.tab button.icon','','small','web/layout.css','.tab .icon { width:26px','中','关闭区方形，文字仍可省略并有完整标题。'],
 ['A05','警告／复制／接管横幅按钮','.banner button','','small','web/layout.css','.banner button { min-height:28px','中','可点击区域不只是一行文字。'],
 ['A06','iframe 大纲入口','#lmd-outline-rail','','small','editor/sandbox.css','#lmd-outline-rail{min-width','中','只剩一个标题时仍应达标。'],
 ['A07','iframe 格式图标','.vditor-toolbar__item button','','square','editor/sandbox.css','height:29px;width:29px;display:grid','低','图标按钮保持正方形、居中。'],
 ['A08','紧凑编辑模式按钮','button','','square-mode','web/layout.css','button { width:30px; height:30px','低','收起图标文字后各按钮不应变成长方形。']
]
const lineno=(f,needle)=>fs.readFileSync(path.join(project,f),'utf8').split(/\r?\n/).findIndex(s=>s.includes(needle))+1;
const details=[];add('\n## 三、问题、修复与同状态复测\n');add('|编号／优先度|页面/状态、视口、选择器|修前→修后尺寸、原 scrollW/clientW|期望、实际修改位置|证据|\n|---|---|---|---|---|')
for(const [id,label,key,name,why,file,needle,severity,goal] of sourceRows){let found;outer:for(const c of cells){for(const [s,r]of Object.entries(data.before[c]?.map||{})){for(const f of r.frames){const b=f.controls.find(q=>q.key.includes(key)&&(!name||q.name===name)&&(why==='small'?(q.rect[2]<23.99||q.rect[3]<23.99):(q.icon&&Math.abs(q.rect[2]-q.rect[3])>.35&&(why!=='square-mode'||['即时渲染','分屏预览','所见即所得'].includes(q.name)))));if(!b)continue;const a=data.after[c]?.map[s]?.frames.flatMap(f=>f.controls).find(q=>q.key===b.key&&q.name===b.name);if(a&&classify('after',c,s)==='通过'&&!data.before[c].global.length&&!provenance.beforeProblem&&r.shot===s+'.png'&&showable(path.join(out,'before',c),r.shot)){found={c,s,b,a};break outer}}}}
 if(!found)continue;const {c,s,b,a}=found,ln=fs.readFileSync(path.join(project,file),'utf8').split(/\r?\n/).findIndex(q=>q.includes(needle))+1,src=file+':'+ln,ok=a.rect[2]>=24&&a.rect[3]>=24&&(why==='small'||Math.abs(a.rect[2]-a.rect[3])<=.35);details.push({id,label,priority:severity,state:s,viewport:c,source:src,reason:why,expected:goal,before:b,after:a,fixed:ok})
 add('|'+id+' '+severity+'|'+label+'；'+s+'；'+c+'；<code>'+b.key+'</code>|'+b.rect.slice(2).join('×')+' → '+a.rect.slice(2).join('×')+'；'+b.scroll.slice(0,2).join('/')+'|'+goal+' '+src+'|[前](before/'+c+'/'+s+'.png)／[后](after/'+c+'/'+s+'.png)，'+(ok?'通过':'有问题')+'|')}
add('\n可复现问题 '+details.length+' 类；表列样本复测通过 '+details.filter(d=>d.fixed).length+' 类。issues.json 保存表中实例的尺寸、scrollW/H、Range、样式、坐标及命中点。所有实例的原始数据见对应格 geometry.json.gz。')
add('\n## 四、方法与复现\n');add('1. 在独立 TEMP 源码快照执行项目原 npm run build，再启动真实 dist/server/main.js。重定向的仅是将一次性票据交给 Explorer 的最后一步；实际应用签发的票据进入全新 Chrome 配置。端口、YAML、根目录、历史和草稿均隔离，不占正式 17680。没有修改鉴权或 CSP。')
add('2. Chrome 设置 appearance 的 Page zoom 实际选 100/125/150%；应用记录 devicePixelRatio、innerWidth/innerHeight、visualViewport.scale。1280×800/125% 对应有效 1024×640 CSS px，页面缩放与系统显示缩放不是一回事。')
add('3. 数据覆盖 0、1、40+ 笔记，12 页签，中文、长英文、连续 URL、中英混排、emoji、多级路径、真实图片和外部文件变化。加载、空、错误通过隔离请求返回夹具构造；保存场景延迟真实 PUT 后放行。')
add('4. 每格截图与数据来自同一渲染状态。逐 frame 查询 rect、computed style、文字 Range、scrollWidth/Height、hit-test；滚动容器真的滚至末端再还原。打开模态界面不把背后内容误称可点击。实际鼠标和键盘覆盖核心交互，额外以 Chrome DevTools 强制 hover/focus-visible/active 样式来检测批量状态的几何变化，不会为测试按遍破坏性操作。')
add('5. 脚本：tests/control-audit.mjs、tests/control-audit-measure.mjs、tests/control-audit-states.mjs、tests/control-audit-report.mjs。为隔离原版/候选构建分别设置 LOCALMD_STAGED_ROOT，运行 node tests/control-audit.mjs before 或 after，最后 node tests/control-audit-report.mjs。无新增依赖。截图：docs/controls-audit/{before,after}/尺寸-z缩放/状态.png，量测与状态记录在相邻 geometry.json.gz、index.json。')
add('\n## 五、未测及边界\n');let missing=0;for(const p of phases)for(const c of cells)for(const s of states)if(classify(p,c,s)==='未测'){missing++;add('- 未测 '+p+' / '+c+' / '+s+'：'+verdict(p,c,s).reason.replace(/\x1b\[[0-9;]*m/g,'').slice(0,180))}
if(!missing)add('- 主矩阵没有标为未测的格；量测问题见下方记录，宽屏抽屉不适用且不计入实测。')
add('- 禁用、加载及保存仅在业务确实存在这些状态的控件上验收；未对每个按钮逐个执行所有实际副作用。未测 Windows 系统 DPI、真手机软键盘、系统读屏器、所有字体回退、浏览器插件叠层及所有可能的组合。Range 是字框，不是字形墨迹光学重心；不能凭截图断言所有文案审美、留白和可读性均完美。')
add('- 搜索/设置/弹窗代表性截图人工复核，不把 600 余张截图宣称为逐张人眼验收。未独立模拟所有不同历史/草稿版本数量、每一种图表内联配置或每一种原生文件选择器；滚动差异内容与编辑正文允许自然滚动，不要求整份正文一次呈现。窄分隔线为拖动手柄，不作为 24px 按钮；若需单独验收拖拽辅助面积，应再设专门标准。');
add('- 当前仅确认布局专项范围，不等同独立 WCAG 认证。单选框按其可点击关联 label 检查；滚动区、虚拟列表中当前不可见的行不冒充当前点击目标。')

// Supplemental: these measurements were deliberately added after the first complete pass.
const extraStates={'full-wysiwyg':'完整工具栏／所见即所得','full-ir':'完整工具栏／即时渲染','full-sv':'完整工具栏／分屏预览','outline':'展开文档大纲＋完整工具栏','sidebar-max':'侧栏拖动可达最大宽','sidebar-min':'侧栏拖动可达最小宽','search-empty':'搜索无匹配项','reader-exit':'退出阅读按钮悬停','watch-warning':'监听中断／重连通知'}
const supplement={},extraResults=data['extra-after']
const extraVerdict=(c,s)=>classify('extra-after',c,s)
add('\n## 六、扩展压力场景（同一浏览器缩放矩阵）\n');add('| 额外状态 |'+widths.join('|')+'|\n|---|'+('---|'.repeat(5)))
for(const [s,label]of Object.entries(extraStates)){add('|'+label+'|'+widths.map(w=>[100,125,150].map(z=>extraVerdict(w+'-z'+z,s)).join('／')).join('|')+'|');for(const c of cells){const v=extraVerdict(c,s);csv.push(csvRow('extra-after',c,s));supplement[v]=(supplement[v]||0)+1}}
sm.supplement=supplement;add('• 扩展场景计数：'+JSON.stringify(supplement)+'；窄屏抽屉没有可拖动分隔条，不列为“最大/最小”通过。辅助脚本：设 LOCALMD_CONTROL_EXTRA=1，再执行 node tests/control-audit-batch.mjs after。')
const xbefore={};for(const c of cells)for(const s of Object.keys(extraStates)){
  const v=classify('extra-before',c,s);xbefore[v]=(xbefore[v]||0)+1;csv.push(csvRow('extra-before',c,s))
}
sm.supplementBefore=xbefore;add('• 同组原始基线对照：'+JSON.stringify(xbefore)+'。全部每格记录在 matrix.csv；基线图在 extra-before/。')
const iter=path.join(out,'iterations'),caseID='390x844-z150'
if(fs.existsSync(path.join(iter,'narrow-saving-before-grid.json.gz'))&&classify('after',caseID,'saving')==='通过'){
 const older=gz(path.join(iter,'narrow-saving-before-grid.json.gz')).find(r=>r.state==='saving'),current=data.after[caseID].map.saving
 const pair=r=>{const qs=r.frames[0].controls.filter(c=>['版本历史','更多'].includes(c.name)&&c.key.startsWith('.document-bar '));return {controls:qs,delta:Math.abs((qs[0].rect[1]+qs[0].rect[3]/2)-(qs[1].rect[1]+qs[1].rect[3]/2))}}
 const b=pair(older),a=pair(current),src='web/layout.css:'+lineno('web/layout.css','.top-controls:has(>.selector)');details.push({id:'A09',priority:'中',label:'保存中按钮组掉到不同排',state:'saving',viewport:caseID,source:src,before:b,after:a,fixed:a.delta<=1});
 add('\n**A09｜极窄＋保存中，历史和更多排成阶梯。** '+caseID+'：.top-controls .more-wrap 与版本历史中心线高度差 '+b.delta+' → '+a.delta+'px。用固定动作列，文案在自己格内自然折行，未隐藏按钮。'+src+'。[中间版问题截图](iterations/narrow-saving-before-grid.png) / [复测](after/'+caseID+'/saving.png)。')
}
if(fs.existsSync(path.join(iter,'outline-over-toolbar-before.json.gz'))&&classify('extra-after',caseID,'outline')==='通过'){
 const before=gz(path.join(iter,'outline-over-toolbar-before.json.gz')).find(r=>r.state==='outline'),after=extraResults[caseID].map.outline
 const hidden=r=>r.frames.flatMap(f=>f.controls).filter(c=>c.key.includes('.vditor-toolbar__item')&&c.obstructor?.includes('outline'));const b=hidden(before),a=hidden(after),src='editor/outline.css:'+lineno('editor/outline.css','#lmd-outline {');
 details.push({id:'A10',priority:'较高',label:'大纲浮卡遮住多行完整格式工具栏',state:'outline',viewport:caseID,source:src,before:b,after:a,fixed:a.length===0});
 add('\n**A10｜大纲弹出卡遮住多行工具栏。** '+caseID+'：中心和两侧命中浮卡而不是格式按钮的目标数 '+b.length+' → '+a.length+'。首版图片与命中数据均保留。'+src+'。[问题截图](iterations/outline-over-toolbar-before.png) / [复测](extra-after/'+caseID+'/outline.png)。')
}
add('\n**全部问题统计：** '+details.length+' 类，'+details.filter(x=>x.fixed).length+' 类配对样本确认修复。前面第三区是主要几何组，A09/A10 为扩展检查发现的跨组件缺陷。')
if(fs.existsSync(path.join(out,'alignment.json'))){const a=JSON.parse(fs.readFileSync(path.join(out,'alignment.json')));add('\n**同行对齐历史记录（无构建标识）：** 曾对模式组、历史/更多、iframe 工具栏的中心线与间隔复查。记录主矩阵 '+a.summary.after.lineGroups+' 组；中心线 >1px：'+a.summary.after.offsetGt1+'；行内重叠：'+a.summary.after.overlaps+'。标签栏滚到最末 '+a.summary.after.tabEnd+'/15。数据 alignment.json，可用 node tests/control-audit-alignment.mjs 复算。')}
add(fs.existsSync(path.join(out,'mobile-focus.json'))?
  '\n**320px 焦点历史记录：** 另见 mobile-focus.json。该文件没有构建标识，不作本次通过凭证。':
  '\n**320px 焦点补测：** 未提供记录。可用 tests/control-audit-mobile-focus.mjs 独立补测。')
const hashes=list=>[...new Set(Object.values(list).map(x=>buildSignature(x.j)).filter(Boolean))]
sm.finalBuilds=hashes(data.after);sm.extendedBuilds=hashes(extraResults);sm.provenance=provenance
add('\n**复测包标识（来自各格实际记录）：** 主矩阵 '+(sm.finalBuilds.join('、')||'无')+'；扩展矩阵 '+(sm.extendedBuilds.join('、')||'无')+'。')
for(const group of groups)for(const [c,e] of Object.entries(data[group])){
  for(const reason of e.global)add('- '+group+' / '+c+'：'+reason)
  for(const [s,reason] of Object.entries(e.stateIssues||{}))add('- '+group+' / '+c+' / '+s+'：'+reason)
}

for(const [n,v] of Object.entries({'report.md':lines.join('\n'),'matrix.csv':'\uFEFF'+csv.join('\r\n')+'\r\n','issues.json':JSON.stringify(details,null,2),'summary.json':JSON.stringify(sm,null,2)}))fs.writeFileSync(path.join(out,n),v)
console.log(JSON.stringify({summary:sm,issues:details.map(v=>[v.id,v.fixed]),missing}))
