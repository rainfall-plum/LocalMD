import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Check, Copy } from 'lucide-react'
import { workspace as ws } from './workspace'
import './filePaths.css'

export function nativePath(rootId: string, relative: string) {
  const root = ws.catalog.roots.find(item => item.id === rootId)
  if (!root) return rootId + (relative ? '/' + relative : '')
  const separator = /^(?:[A-Za-z]:|\\)/.test(root.path) ? '\\' : '/'
  return relative ? root.path.replace(/[\\/]+$/, '') + separator + relative.replace(/[\\/]/g, separator) : root.path
}

// A slower explicit export must not overwrite a newer in-app copy action.
let copyIntent=0
const pendingCopyWork=new Set<()=>void>()
export function beginCopyIntent(){
  const intent=++copyIntent
  for(const cancel of [...pendingCopyWork])cancel()
  return intent
}
export function cancelOnNewCopyIntent(cancel:()=>void){
  pendingCopyWork.add(cancel)
  return ()=>{pendingCopyWork.delete(cancel)}
}
export function isCopyIntentCurrent(intent:number){return copyIntent===intent}
// A newly initiated trusted native copy or cut also wins over any pending
// portable conversion. No clipboard reads/writes are performed here.
if(typeof document!=='undefined')for(const event of ['copy','cut'] as const)
  document.addEventListener(event,e=>{if(e.isTrusted)beginCopyIntent()},{capture:true})
export async function copyValue(value: string, { announce = true, success = '已复制', intent=beginCopyIntent() } = {}) {
  if(!isCopyIntentCurrent(intent))return false
  try {
    await navigator.clipboard.writeText(value)
    if (announce && isCopyIntentCurrent(intent)) ws.notify(success)
    return true
  } catch {
    if (announce && isCopyIntentCurrent(intent)) ws.notify('无法访问剪贴板，请检查浏览器权限。', true)
    return false
  }
}

export function CopyPath({ path, children, action = '复制路径', compact = false, current = false }: {
  path: string; children?: ReactNode; action?: string; compact?: boolean; current?: boolean
}) {
  const [result, setResult] = useState<{ path: string; copied: boolean }>()
  const request = useRef(0)
  const active = result?.path === path ? result : undefined
  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(undefined), 2400)
    return () => clearTimeout(timer)
  }, [result])
  const state = active ? (active.copied ? 'success' : 'error') : undefined
  const Icon = state === 'success' ? Check : state === 'error' ? AlertCircle : Copy
  return <span className="path-copy" data-compact={compact || undefined} data-copy-state={state}>
    <button type="button" className="path-copy-button" aria-current={current ? 'page' : undefined}
      aria-label={action + '：' + path} title={action + '：' + path} onClick={async () => {
        const id = ++request.current
        // Modal dialogs live in the browser top layer, in front of workspace toasts.
        const copied = await copyValue(path, { announce: compact, success: '已复制路径' })
        if (id === request.current) setResult({ path, copied })
      }}>
      <span className="path-copy-label">{children ?? <code translate="no">{path}</code>}</span>
      <Icon size={13} aria-hidden="true" />
    </button>
    <span className="path-copy-status" aria-live={compact ? undefined : 'polite'}>
      {state === 'success' ? '已复制路径' : state === 'error' ? '无法访问剪贴板，请检查浏览器权限。' : ''}
    </span>
  </span>
}
