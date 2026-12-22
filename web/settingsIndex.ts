// Labels and grouping shared by the settings dialog and its tests.
// Editable browser preferences live in the main view; server policies stay read-only.
export const preferenceGroups = [
  {
    id: 'appearance',
    label: '外观',
    items: [
      { id: 'theme', label: '主题' },
      { id: 'width', label: '全宽显示' },
      { id: 'documentLinks', label: '浏览器地址' },
    ],
  },
  {
    id: 'editor',
    label: '编辑器',
    items: [
      { id: 'toolbar', label: '编辑工具栏' },
      { id: 'markdownConversion', label: '默认允许 Markdown 格式转换' },
    ],
  },
] as const

export type PreferenceId = typeof preferenceGroups[number]['items'][number]['id']

export const policyGroups = [
  {
    id: 'documents',
    label: '文档',
    items: [
      { id: 'roots', label: '监听目录' },
      { id: 'scan', label: '扫描范围' },
      { id: 'excludes', label: '排除规则' },
      { id: 'size', label: '编辑大小上限' },
      { id: 'mode', label: '默认编辑模式' },
    ],
  },
  {
    id: 'saving',
    label: '保存',
    items: [
      { id: 'original', label: '保存方式' },
      { id: 'draft', label: '恢复草稿' },
      { id: 'history', label: '版本保留' },
    ],
  },
  {
    id: 'service',
    label: '服务',
    items: [
      { id: 'access', label: '访问范围' },
      { id: 'config', label: '配置文件' },
    ],
  },
] as const

export type PolicyId = typeof policyGroups[number]['items'][number]['id']
