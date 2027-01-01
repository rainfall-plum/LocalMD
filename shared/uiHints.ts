/** One ephemeral hint for the page (including modal dialogs); no listeners on
 * individual controls, no scanning the tree and no changes to Markdown DOM. */
export function installUiHints(editorChrome = false) {
  const controller = new AbortController(), options = { capture: true, signal: controller.signal }
  const tip = document.createElement('div')
  // Keep native title hints intact on browsers without top-layer popovers.
  if (typeof tip.showPopover !== 'function') return () => controller.abort()
  tip.className = 'lmd-ui-hint'
  tip.id = 'lmd-ui-hint'
  tip.setAttribute('role', 'tooltip')
  tip.popover = 'manual'
  let target: HTMLElement | null = null, text = '', savedTitle: string | null = null
  let temporaryName: string | null = null, maskedTitle = false
  let showTimer = 0, leaveTimer = 0, described = false
  let dismissed = false, pointerOwner: HTMLElement | null = null
  let tipBounds: { left: number; top: number; right: number; bottom: number } | null = null
  // The selection type trigger explains itself once its own flyout is
  // visible. Don't put an unrelated tooltip above that interactive menu.
  const blockedHint = (el: HTMLElement) => editorChrome && el.matches('.lmd-selection-type-button[aria-expanded=true]')
  const observer = new MutationObserver(records => {
    const el = target
    if (!el) return
    if (blockedHint(el)) return stop()
    if (records.some(record => record.attributeName === 'title')) {
      // An action can change while still hovered (for example after saving).
      // React owns the new value. Mask it until actual leave instead of letting
      // Chrome display a second, native bubble while the pointer is stationary.
      maskTitle(el); observer.takeRecords()
    }
    if (temporaryName && el.getAttribute('aria-label') !== temporaryName) temporaryName = null
    text = savedTitle?.trim() || (!temporaryName ? el.getAttribute('aria-label') ?? '' : '')
    if (temporaryName && text && temporaryName !== text) { temporaryName = text; el.setAttribute('aria-label', text); observer.takeRecords() }
    if (!text) return stop()
    if (!dismissed && tip.matches(':popover-open')) { paint(); position() }
  })
  const resize = new ResizeObserver(() => {
    if (!target || !target.isConnected || !target.getClientRects().length) stop()
    else if (tip.matches(':popover-open')) position()
  })
  function maskTitle(el: HTMLElement) {
    savedTitle = el.getAttribute('title')
    // An aria-only icon can also inherit the native tooltip of its container.
    maskedTitle = !!savedTitle || (savedTitle === null && !!el.parentElement?.closest<HTMLElement>('[title]')?.title)
    if (maskedTitle) el.setAttribute('title', '')
  }
  function paint() {
    if (!target) return
    const detail = target.dataset.hintDetail
    if (!detail || !text.endsWith(' · ' + detail)) { tip.textContent = text; return }
    const caption = document.createElement('span'), meta = document.createElement('span')
    caption.className = 'lmd-hint-caption'; meta.className = 'lmd-hint-detail'
    caption.textContent = text.slice(0, -detail.length - 3)
    meta.textContent = detail
    tip.replaceChildren(caption, meta)
  }
  function hide() {
    clearTimeout(showTimer); clearTimeout(leaveTimer); leaveTimer = 0
    tipBounds = null
    if (target && described) {
      const ids = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== tip.id)
      if (ids.length) target.setAttribute('aria-describedby', ids.join(' '))
      else target.removeAttribute('aria-describedby')
    }
    described = false
    if (tip.matches(':popover-open')) tip.hidePopover()
    tip.removeAttribute('data-leaving'); tip.remove()
  }
  function stop() {
    hide()
    observer.disconnect(); resize.disconnect()
    if (target) {
      if (maskedTitle && target.getAttribute('title') === '') {
        if (savedTitle === null) target.removeAttribute('title')
        else target.setAttribute('title', savedTitle)
      }
      if (temporaryName && target.getAttribute('aria-label') === temporaryName) target.removeAttribute('aria-label')
    }
    target = pointerOwner = null; savedTitle = temporaryName = null; maskedTitle = dismissed = false
  }
  function dismiss() {
    // A top-layer change or keyboard input can clear :hover in Chromium
    // even when the physical mouse hasn't moved off its trigger.
    if (target && (target === pointerOwner || target.matches(':hover'))) { dismissed = true; hide() }
    else stop()
  }
  function owner(node: EventTarget | null) {
    if (!(node instanceof Element) || tip.contains(node) || node.closest('iframe,textarea,select,option')) return null
    // Never touch an authored title, even in the read-only Markdown preview.
    if (editorChrome && node.closest('.vditor-reset,.vditor-tooltipped,#lmd-outline nav,.vditor-hint [data-tag]')) return null
    const el = node.closest<HTMLElement>('[title],button[aria-label]')
    if (!(el instanceof HTMLElement) || el.closest('[inert],[hidden]') || blockedHint(el)) return null
    // Visible button text already explains the action. An explicit title may
    // still add useful context such as a shortcut, full path or disabled reason.
    return (el.title.trim() || (el === target && savedTitle) ||
      (el.matches('button[aria-label]') && !el.textContent?.trim())) ? el : null
  }
  function position() {
    if (!target) return
    const box = target.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight
    const inset = 8, gap = 6, below = box.bottom + gap, above = box.top - gap - h
    const top = below + h <= innerHeight - inset || (above < inset && innerHeight - box.bottom >= box.top) ? below : above
    const left = Math.max(inset, Math.min((box.left + box.right - w) / 2, innerWidth - inset - w))
    const y = Math.max(inset, Math.min(top, innerHeight - inset - h))
    tip.style.left = left + 'px'; tip.style.top = y + 'px'
    tipBounds = { left, top: y, right: left + w, bottom: y + h }
  }
  function begin(el: HTMLElement | null, delay: number) {
    keepVisible()
    if (!el) return stop()
    if (el === target) return
    stop()
    target = el
    text = el.title.trim() || el.getAttribute('aria-label') || ''
    if (!text) return stop()
    maskTitle(el)
    if (savedTitle) {
      // Keep buttons that relied on title for their accessible name labelled.
      if (el.matches('button,a,input,[role=button]') && !el.textContent?.trim() && !el.hasAttribute('aria-labelledby') && !el.hasAttribute('aria-label')) {
        temporaryName = text; el.setAttribute('aria-label', text)
      }
    }
    observer.observe(el, {attributes:true, attributeFilter:['title','aria-label','data-hint-detail','aria-expanded']})
    resize.observe(el)
    showTimer = window.setTimeout(() => {
      if (target !== el || !el.isConnected || !el.getClientRects().length || blockedHint(el)) return stop()
      paint()
      ;(el.closest('dialog[open]') || document.body).append(tip)
      if (el.getAttribute('aria-label') !== text && el.textContent?.trim() !== text) {
        el.setAttribute('aria-describedby', [el.getAttribute('aria-describedby'), tip.id].filter(Boolean).join(' '))
        described = true
      }
      tip.showPopover(); position()
    }, delay)
  }
  function keepVisible() {
    clearTimeout(leaveTimer); leaveTimer = 0; tip.removeAttribute('data-leaving')
  }
  function overBubble(e: PointerEvent) {
    const b = tipBounds
    return b !== null && e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom
  }
  function leaveSoon() {
    if (!target || leaveTimer) return
    tip.setAttribute('data-leaving','')
    leaveTimer = window.setTimeout(stop, 180)
  }
  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch' || e.buttons) return
    const el = owner(e.target)
    if (el) begin(el, 400)
    else if (overBubble(e)) keepVisible()
    else leaveSoon()
    pointerOwner = el
  }, options)
  document.addEventListener('pointerout', e => {
    if (!target || e.pointerType === 'touch') return
    pointerOwner = owner(e.relatedTarget)
    if (pointerOwner === target || (e.relatedTarget !== null && overBubble(e))) { keepVisible(); return }
    leaveSoon()
  }, options)
  // The top-layer hint is deliberately transparent to hit-testing. A mouse
  // can still dwell over its text; coordinates, not the event target, keep
  // it open. If another named control is entered, its own hint takes priority.
  // The movement check only uses cached bounds and runs while a hint is active.
  document.addEventListener('pointermove', e => {
    if (!target || e.pointerType === 'touch' || e.buttons) return
    const el = owner(e.target)
    if (el && el !== target) begin(el, 400)
    else if (el === target || overBubble(e)) keepVisible()
    else leaveSoon()
    pointerOwner = el
  }, {...options, passive:true})
  document.addEventListener('focusin', e => {
    if (e.target instanceof Element && e.target.matches(':focus-visible')) begin(owner(e.target), 0)
  }, options)
  document.addEventListener('focusout', e => { if (e.target === target) dismiss() }, options)
  document.addEventListener('pointerdown', dismiss, options)
  document.addEventListener('keydown', e => {if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) dismiss()}, options)
  document.addEventListener('scroll', e => { if (!tip.contains(e.target as Node)) dismiss() }, {...options, passive:true})
  window.addEventListener('resize', dismiss, options)
  window.addEventListener('blur', dismiss, options)
  return () => {controller.abort(); stop()}
}
