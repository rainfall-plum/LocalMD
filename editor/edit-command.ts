// S3 command decisions are returned by the *existing* event owner. This
// module describes a command's intent and consumption, not a second router.
// It never reads Selection, calls preventDefault, mutates data, or renders.
export type CommandOwner =
  'permissions'|'ime'|'native-ui'|'protection'|'code'|'table'|'fold'|'list'|'source'|'paragraph'|'native'
export type CommandId = `${CommandOwner}.${string}`

// Priority classes document ownership before a specific executor is called.
// Code and table are deliberately peers; their nested context/old handler
// determines which is eligible. New blanket interception is not authorized.
export const COMMAND_PRIORITY={
  native:0,text:10,structure:20,specific:30,guard:40,external:50,
} as const
export type CommandPriority=keyof typeof COMMAND_PRIORITY
export const COMMAND_OWNER_PRIORITY:Readonly<Record<CommandOwner,CommandPriority>>={
  permissions:'external',ime:'external','native-ui':'external',protection:'guard',
  code:'specific',table:'specific',fold:'specific',list:'structure',source:'structure',
  paragraph:'text',native:'native',
}

type Passive<K extends 'noOp'|'rejected'|'unsupported'> = Readonly<{
  kind:K;owner:CommandOwner;reason:string;consume:boolean
}>
type Active<K extends 'navigation'|'mutation',P> = Readonly<{
  kind:K;owner:CommandOwner;command:CommandId;plan:P;consume:true
}>
export type CommandDecision<P=unknown> =
  | Readonly<{kind:'delegateNative'}>
  | Passive<'noOp'>|Passive<'rejected'>|Passive<'unsupported'>
  | Active<'navigation',P>|Active<'mutation',P>

// A handled boundary/no-op is different from a native delegation. Every
// passive result names its owner, reason, and whether the event is consumed;
// this preserves intentional fall-through for unsupported contexts.
export function decisionConsumes<P>(decision:CommandDecision<P>):boolean{
  return decision.kind!=='delegateNative'&&decision.consume
}
