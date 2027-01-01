/** Browser-local typography, independent of Markdown, history and file storage. */
export const documentDensityOptions = [
  {value:'default',label:'默认'},
  {value:'notion',label:'Notion 风格'},
  {value:'compact',label:'紧凑大纲'},
  {value:'docs',label:'GitHub 文档'},
  {value:'relaxed',label:'舒展阅读'},
  {value:'book',label:'宋体书页'},
  {value:'draft',label:'等宽手稿'},
  {value:'kai',label:'楷体随笔'},
] as const
export type DocumentDensity = typeof documentDensityOptions[number]['value']
export const defaultDocumentDensity:DocumentDensity = 'default'
export function isDocumentDensity(value:unknown):value is DocumentDensity{
  return documentDensityOptions.some(option=>option.value===value)
}
export function normalizeDocumentDensity(value:unknown):DocumentDensity{
  return isDocumentDensity(value)?value:defaultDocumentDensity
}
