// One index for the owner settings dialog. Each setting belongs to one category.
export const preferenceLabels = {
  theme:'主题', documentDensity:'正文排版', width:'全宽显示', documentLinks:'浏览器地址', documentWidthPercent:'正文宽度', widthPreviewTransparency:'设置背景透明度',
  directoryHeading:'目录页标题大小', persistenceMode:'文档保存模式', saveTrigger:'保存时机', toolbar:'编辑工具栏', nestedOrderedMarkers:'子级有序列表编号', showHeadingActions:'显示标题批量调整', blockEditing:'块状编辑', autoContextPanel:'自动显示块属性窗', selectionToolbar:'选区浮动工具栏', markdownConversion:'默认允许 Markdown 格式转换',
} as const
export const policyLabels = {
  roots:'监听目录', scan:'扫描范围', excludes:'排除规则', size:'编辑大小上限', mode:'默认编辑模式',
  original:'保存方式', draft:'恢复草稿', history:'版本保留', access:'访问范围', config:'配置文件',
} as const
export type PreferenceId = keyof typeof preferenceLabels
export type PolicyId = keyof typeof policyLabels
// One source of truth for panel grouping, tab order and preference coverage.
export const editorPreferenceGroups = [
  {id:'saving',title:'保存策略', keys:['persistenceMode','saveTrigger']},
  {id:'writing',title:'编辑偏好', keys:['toolbar','blockEditing','autoContextPanel','selectionToolbar','nestedOrderedMarkers','showHeadingActions','markdownConversion']},
] as const satisfies readonly {id:string;title:string;keys:readonly PreferenceId[]}[]
export const settingsCategories = [
  {id:'appearance', label:'外观', preferences:['theme','documentDensity','documentLinks'], policies:[]},
  {id:'width', label:'编辑区宽度', preferences:['width','documentWidthPercent','widthPreviewTransparency'], policies:[]},
  {id:'editor', label:'编辑与保存', preferences:[...editorPreferenceGroups[0].keys,...editorPreferenceGroups[1].keys], policies:['mode','size','original','draft','history']},
  {id:'workspace', label:'工作区', preferences:[], policies:[]},
  {id:'documents', label:'文档目录', preferences:['directoryHeading'], policies:['roots','scan','excludes']},
  {id:'storage', label:'存储与维护', preferences:[], policies:[]},
  {id:'service', label:'局域网与服务', hostControl:'lanAccess', preferences:[], policies:['access','config']},
] as const satisfies readonly {id:string; label:string; hostControl?:'lanAccess'; preferences:readonly PreferenceId[]; policies:readonly PolicyId[]}[]
export type CategoryId = typeof settingsCategories[number]['id']
