// Only opaque document-local keys and pixel widths are persisted.
export type TableWidthMap=Record<string,number[]>
export const tableWidthKey=/^tw1-[0-9a-f]{64}$/
export const minTableColumn=42,maxTableColumn=4096,maxTableColumns=64
export function validWidths(value:unknown):value is number[]{
  return Array.isArray(value)&&value.length>=2&&value.length<=maxTableColumns&&
    value.every(x=>Number.isInteger(x)&&x>=minTableColumn&&x<=maxTableColumn)
}
