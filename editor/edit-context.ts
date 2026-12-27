// Shared, read-only description of one editor selection/event. This is not a
// source map, command plan, persistence revision, or permission to mutate.
export type EditMode = 'wysiwyg'|'ir'|'sv'
export type ContextKind = 'paragraph'|'heading'|'listMain'|'listChild'|'task'|'quote'|
  'codeFence'|'inlineCode'|'tableCell'|'foldTitle'|'foldChild'|'image'|'unknown'
export type Confidence = 'exact'|'ambiguous'|'overBudget'|'unsupported'
export type SelectionDirection = 'forward'|'backward'|'none'
export type SourceRange = Readonly<{start:number;end:number}> // UTF-16 half-open
export type DomPoint = Readonly<{node:Node;offset:number}>
export type EditSelection =
  | Readonly<{kind:'source';anchor:number;focus:number;start:number;end:number;direction:SelectionDirection;collapsed:boolean}>
  | Readonly<{kind:'rich';anchor:DomPoint;focus:DomPoint;start:DomPoint;end:DomPoint;direction:SelectionDirection;collapsed:boolean}>
  | Readonly<{kind:'unknown';direction:'none'}>

export type EditGuards = Readonly<{
  readOnly?:boolean; blocked?:boolean; reading?:boolean; loading?:boolean; composing?:boolean
}>
export type EventOwner = 'editor'|'nativeField'|'toolbar'|'preview'|'outside'
export type EditCapability = 'editable'|'readOnly'|'blocked'|'reading'|'loading'|'composing'|'nativeField'|'outside'|'protected'|'unknown'
// 'clear' means the resolver found no local protection witness. It does NOT
// supersede the existing command-specific guards; cross-block is often unknown.
export type ProtectedSelection = 'clear'|'known'|'unknown'

export type EditContext = Readonly<{
  mode:EditMode; kind:ContextKind; ancestors:readonly ContextKind[]
  selection:EditSelection; range:SourceRange|null; confidence:Confidence
  owner:EventOwner; capability:EditCapability; guards:EditGuards
  protectedSelection:ProtectedSelection; startKind:ContextKind; endKind:ContextKind
  // These are supplied by the owner, never inferred from a DOM or server rev.
  docId?:string; sourceRevision?:number; epoch?:number
}>

export function editCapability(owner:EventOwner, guards:EditGuards, editable:boolean, protectedPoint=false):EditCapability {
  if(owner==='nativeField')return 'nativeField'
  if(owner!=='editor')return owner==='preview'?'protected':'outside'
  if(guards.composing)return 'composing'
  if(guards.loading)return 'loading'
  if(guards.reading)return 'reading'
  if(guards.blocked)return 'blocked'
  if(guards.readOnly||!editable)return 'readOnly'
  return protectedPoint?'protected':'editable'
}

// Keep selectionStart/End ordered; anchor/focus encode direction. Chromium's
// textarea selectionDirection may be "none" even on a noncollapsed range.
export function sourceSelection(start:number,end:number,direction:SelectionDirection):Extract<EditSelection,{kind:'source'}> {
  const collapsed=start===end
  return {kind:'source',start,end,anchor:direction==='backward'?end:start,
    focus:direction==='backward'?start:end,direction:collapsed?'none':direction,collapsed}
}
