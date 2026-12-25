import type { DiagnosticReason } from './logging.js'

// An allowlist of stable, path-free outcomes from reveal-in-explorer.ps1.
// Existing success (0/10) and pre-handoff fallback (-1/1/13) are handled by
// the caller, not interpreted as presentation success by this module.
type RevealFailure = { status: 409 | 503; code: 'EXPLORER_BACKGROUND' | 'EXPLORER_UNCONFIRMED' | 'EXPLORER_WINDOW_STATE'; reason: DiagnosticReason }
const background: Record<number, DiagnosticReason> = {
  11: 'presentation-not-confirmed',
  15: 'initial-not-browser',
  16: 'initial-intent-unverified',
  17: 'later-input-changed',
  18: 'later-foreground-changed',
}
export function revealFailure(exit: number | null, fallbackOpened = false): RevealFailure | undefined {
  if (exit !== null && Object.hasOwn(background, exit))
    return { status: 409, code: 'EXPLORER_BACKGROUND', reason: background[exit]! }
  if (exit === 14)
    return { status: 503, code: 'EXPLORER_WINDOW_STATE', reason: 'window-state-unconfirmed' }
  if (exit === 12 || exit === 19 || exit === null || (fallbackOpened && (exit === -1 || exit === 1 || exit === 13)))
    return { status: 503, code: 'EXPLORER_UNCONFIRMED',
      reason: exit === 19 ? 'target-no-longer-confirmed' : exit === null ? 'helper-no-result' : fallbackOpened ? 'helper-fallback' : 'target-unconfirmed' }
}
export function revealFailureMessage(failure: RevealFailure, select: boolean) {
  const located = select ? '已选中目标文档' : '已定位目标目录'
  if(failure.code==='EXPLORER_BACKGROUND' && (failure.reason==='initial-intent-unverified'||failure.reason==='initial-not-browser'))
    return located+'。未确认原页面仍在等待，未将窗口置前。可从任务栏查看。'
  if(failure.code==='EXPLORER_BACKGROUND' && (failure.reason==='later-input-changed'||failure.reason==='later-foreground-changed'))
    return located+'。为避免打断后续操作，未将窗口置前。可从任务栏查看。'
  if (failure.code === 'EXPLORER_BACKGROUND')
    return (select ? '已选中目标文档' : '已定位目标目录') + '，但 Windows 未将资源管理器切到前台。请从任务栏打开。'
  if (failure.code === 'EXPLORER_WINDOW_STATE')
    return '未能确认资源管理器已恢复普通窗口状态，请检查该窗口。'
  return '已请求打开资源管理器，尚未确认' + (select ? '目标文档已选中' : '目标目录窗口') + '。请查看任务栏。'
}
