import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject, type CSSProperties } from 'react'
import { X } from 'lucide-react'
import { CopyPath } from './filePaths'
import { workspace as ws } from './workspace'
import './dialogs.css'

const dismiss = () => ws.dialog()

type PanelProps = {
  title: ReactNode; children: ReactNode; subtitle?: string; copySubtitle?: string; subtitleAction?: string; context?: string; wide?: boolean; variant?: 'settings' | 'confirm' | 'form' | 'search'
  widthPreviewTransparency?:number; onDismiss?: () => void; lightDismiss?: boolean; leading?: ReactNode; badge?: ReactNode; focusKey?: string; motionKey?: string; initialFocus?: RefObject<HTMLElement | null>; returnFocus?: RefObject<HTMLElement | null>
}
export function Panel({ title, subtitle, copySubtitle, subtitleAction, context, children, wide = false, variant, onDismiss = dismiss, lightDismiss = false, leading, badge, focusKey, motionKey = focusKey, initialFocus, returnFocus, widthPreviewTransparency }: PanelProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const pointerOutside = useRef(false)
  const id = useId()
  useLayoutEffect(() => {
    const el = ref.current!
    const opener = returnFocus?.current ?? document.activeElement
    el.showModal()
    const first = initialFocus?.current ?? heading.current
    first?.focus({ preventScroll: true })
    return () => {
      const ownedFocus = el.contains(document.activeElement)
      el.close()
      if (!ownedFocus || !document.hasFocus() || document.querySelector('dialog[open]')) return
      if (document.activeElement !== document.body && document.activeElement !== opener && !el.contains(document.activeElement)) return
      const fallback = document.querySelector<HTMLElement>('[data-dialog-return]') ?? document.querySelector<HTMLElement>('main button:not(:disabled)')
      const restore = opener instanceof HTMLElement && opener.isConnected && opener !== document.body ? opener : fallback
      restore?.focus({ preventScroll: true })
    }
  }, [])
  useLayoutEffect(() => {
    if (focusKey === undefined) return
    heading.current?.focus({ preventScroll: true })
  }, [focusKey])
  // Animate only the newly presented view. The native modal and its focus, hit
  // testing, scroll surfaces and editor lifetime do not depend on animation.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const effects = Array.from(el.children, part =>
      part.animate([{ opacity: .84 }, { opacity: 1 }], { duration: 110, easing: 'ease-out' }))
    return () => { for (const effect of effects) effect.cancel() }
  }, [motionKey])
  function outside(el: HTMLElement, x: number, y: number) {
    const b = el.getBoundingClientRect()
    return x < b.left || x > b.right || y < b.top || y > b.bottom
  }
  return <dialog ref={ref} className={'md-panel' + (wide ? ' wide' : '') + (variant ? ' md-panel-' + variant : '')} aria-labelledby={id} aria-describedby={context ? id + '-context' : undefined}
    data-width-preview={variant==='settings'&&widthPreviewTransparency!==undefined?'':undefined}
    style={variant==='settings'&&widthPreviewTransparency!==undefined?{'--width-preview-transparency':widthPreviewTransparency+'%'} as CSSProperties:undefined}
    onCancel={e => { e.preventDefault(); onDismiss() }}
    onKeyDown={e => {
      // Handle keyboard dismissal before the browser's native close watcher.
      // Repeated Esc can otherwise close a dialog even after a previous cancel was vetoed.
      // Leave IME candidate windows and native select popups to the browser.
      if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing &&
          e.nativeEvent.keyCode !== 229 && !(e.target instanceof HTMLSelectElement)) {
        e.preventDefault(); e.stopPropagation(); if (!e.repeat) onDismiss(); return
      }
      if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return
      const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], details > summary:first-of-type, [tabindex="0"]')].filter(el => {
        if (el.tabIndex < 0 || el.matches(':disabled') || el.closest('[hidden], [inert]') ||
            !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') return false
        // The first summary remains reachable when its disclosure is closed; its body does not.
        for (let closed = el.closest('details:not([open])'); closed; closed = closed.parentElement?.closest('details:not([open])') ?? null) {
          if (!closed.querySelector(':scope > summary')?.contains(el)) return false
        }
        if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name || el.checked) return true
        return ![...e.currentTarget.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked')].some(radio => radio.name === el.name && radio.form === el.form)
      })
      if (!items.length) { e.preventDefault(); heading.current?.focus(); return }
      if (e.shiftKey && (document.activeElement === items[0] || document.activeElement === heading.current)) {
        e.preventDefault(); items[items.length - 1].focus()
      } else if (!e.shiftKey && document.activeElement === items[items.length - 1]) {
        e.preventDefault(); items[0].focus()
      }
    }}
    onPointerDown={e => { pointerOutside.current = e.button === 0 && e.target === e.currentTarget && outside(e.currentTarget, e.clientX, e.clientY) }}
    onPointerCancel={() => { pointerOutside.current = false }}
    onPointerUp={e => {
      const beganOutside = pointerOutside.current; pointerOutside.current = false
      if (lightDismiss && beganOutside && e.target === e.currentTarget && outside(e.currentTarget, e.clientX, e.clientY)) onDismiss()
    }}>
    <header className="panel-header">
      <div className="panel-heading">
        {leading || badge
          ? <div className="panel-title-row">
              {leading}
              <h2 ref={heading} tabIndex={-1} id={id}>{title}</h2>
              {badge}
            </div>
          : <h2 ref={heading} tabIndex={-1} id={id}>{title}</h2>}
        {subtitle && <p className="panel-subtitle" title={subtitle}>{copySubtitle ? <CopyPath path={copySubtitle} action={subtitleAction}>{subtitle}</CopyPath> : subtitle}</p>}
        {context && <p className="panel-context" id={id + '-context'}>{context}</p>}
      </div>
      <button type="button" className="icon panel-close" title="关闭" aria-label="关闭对话框" onClick={onDismiss}><X /></button>
    </header>
    {children}
  </dialog>
}

export function PanelActions({ detail, secondary, children }: { detail?: ReactNode; secondary?: ReactNode; children: ReactNode }) {
  return <footer className="panel-footer">
    {detail && <div className="panel-action-detail">{detail}</div>}
    <div className="panel-actions">
      {secondary && <div className="panel-secondary">{secondary}</div>}
      <div className="panel-primary">{children}</div>
    </div>
  </footer>
}
