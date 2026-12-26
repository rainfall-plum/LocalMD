// A browser display preference, never a Markdown representation.
export type NestedOrderedMarkers = 'decimal' | 'lower-alpha'
export const isNestedOrderedMarkers = (v:unknown):v is NestedOrderedMarkers => v==='decimal'||v==='lower-alpha'
export const nestedOrderedOptions = [['decimal','1. 2. 3.'],['lower-alpha','a. b. c.']] as const
