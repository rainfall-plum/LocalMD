// Owner default for newly authored runs; guests can still choose how to read unannotated Markdown.
export type NestedOrderedMarkers = 'decimal' | 'lower-alpha' | 'lower-roman'
export const isNestedOrderedMarkers = (v:unknown):v is NestedOrderedMarkers => v==='decimal'||v==='lower-alpha'||v==='lower-roman'
export const nestedOrderedOptions = [['decimal','1. 2. 3.'],['lower-alpha','a. b. c.'],['lower-roman','i. ii. iii.']] as const
