/** Browser-local owner presentation settings; never part of a document or server policy. */
export const recommendedDocumentWidth = 960
export const minDocumentWidthPercent = 40
export const maxDocumentWidthPercent = 100
export const minReadableDocumentWidth = 320
export const defaultWidthPreviewTransparency = 35
export const maxWidthPreviewTransparency = 95
export type DocumentWidthPercent = number | null
export type ContentWidthMetrics = {pane:number;column:number;mode:'wysiwyg'|'ir'|'sv';reading:boolean}
export const isDocumentWidthPercent = (value:unknown): value is DocumentWidthPercent =>
  value===null || (typeof value==='number' && Number.isInteger(value) && value>=minDocumentWidthPercent && value<=maxDocumentWidthPercent)
export const isWidthPreviewTransparency = (value:unknown): value is number =>
  typeof value==='number' && Number.isInteger(value) && value>=0 && value<=maxWidthPreviewTransparency
// A percentage is relative to the entire rendered pane, not the browser window
// or the raw Markdown textarea. The existing CSS gutter remains the outer clamp.
export function documentColumnLimit(value:unknown):string|undefined {
  return isDocumentWidthPercent(value) && value!==null ? 'max('+minReadableDocumentWidth+'px, '+value+'%)' : undefined
}
export function actualColumnPercent(metrics?:ContentWidthMetrics){
  if(!metrics || metrics.pane<=0 || !Number.isFinite(metrics.column))return undefined
  return Math.max(0,Math.min(100,Math.round(metrics.column*100/metrics.pane)))
}
export function recommendedColumnPercent(metrics?:ContentWidthMetrics){
  if(!metrics || metrics.pane<=0)return undefined
  return actualColumnPercent({...metrics,column:Math.min(recommendedDocumentWidth,metrics.column)})
}
export function isContentWidthMetrics(value:unknown):value is ContentWidthMetrics{
  if(!value||typeof value!=='object')return false
  const m=value as Partial<ContentWidthMetrics>
  return Number.isInteger(m.pane)&&Number.isInteger(m.column)&&m.pane!>0&&m.column!>=0&&m.column!<=m.pane!&&m.pane!<=65536&&
    (m.mode==='wysiwyg'||m.mode==='ir'||m.mode==='sv')&&typeof m.reading==='boolean'
}
