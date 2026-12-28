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
  let temporaryName = false, showTimer = 0, leaveTimer = 0, described = false
  const observer = new MutationObserver(records => {
    if (!target) return
    // React/Vditor may change the action while the pointer stays still.
    if (records.some(record => record.attributeName === 'title')) {
      savedTitle = null // an external update, including an empty title, wins
      stop()
    } else if (savedTitle === null && !target.getAttribute('aria-label')) stop()
    else if (savedTitle === null && tip.matches(':popover-open')) {
      text = target.getAttribute('aria-label')!
      tip.textContent = text
      position()
    }
  })
  const resize = new ResizeObserver(() => {
    if (!target || !target.isConnected || !target.getClientRects().length) stop()
    else if (tip.matches(':popover-open')) position()
  })
  function stop() {
    clearTimeout(showTimer); clearTimeout(leaveTimer)
    observer.disconnect(); resize.disconnect()
    if (target) {
      if (savedTitle !== null && target.getAttribute('title') === '') target.setAttribute('title', savedTitle)
      if (temporaryName && target.getAttribute('aria-label') === text) target.removeAttribute('aria-label')
      if (described) {
        const ids = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== tip.id)
        if (ids.length) target.setAttribute('aria-describedby', ids.join(' '))
        else target.removeAttribute('aria-describedby')
      }
    }
    target = null; savedTitle = null; temporaryName = described = false
    if (tip.matches(':popover-open')) tip.hidePopover()
    tip.removeAttribute('data-leaving'); tip.remove()
  }
  function owner(node: EventTarget | null) {
    if (!(node instanceof Element) || tip.contains(node) || node.closest('iframe,textarea,select,option')) return null
    // Never touch an authored title, even in the read-only Markdown preview.
    if (editorChrome && node.closest('.vditor-reset,.vditor-tooltipped,#lmd-outline nav,.vditor-hint [data-tag]')) return null
    const el = node.closest<HTMLElement>('[title],button[aria-label]')
    if (!(el instanceof HTMLElement) || el.closest('[inert],[hidden]')) return null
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
    tip.style.left = Math.max(inset, Math.min((box.left + box.right - w) / 2, innerWidth - inset - w)) + 'px'
    tip.style.top = Math.max(inset, Math.min(top, innerHeight - inset - h)) + 'px'
  }
  function begin(el: HTMLElement | null, delay: number) {
    clearTimeout(leaveTimer); tip.removeAttribute('data-leaving')
    if (!el) return stop()
    if (el === target) return
    stop()
    target = el
    text = el.title.trim() || el.getAttribute('aria-label') || ''
    if (!text) return stop()
    if (el.hasAttribute('title') && el.title) {
      savedTitle = el.title
      // Empty (not absent) also prevents an inherited second native popup.
      // Keep buttons that relied on title for their accessible name labelled.
      if (el.matches('button,a,input,[role=button]') && !el.textContent?.trim() && !el.hasAttribute('aria-labelledby') && !el.hasAttribute('aria-label')) {
        temporaryName = true; el.setAttribute('aria-label', text)
      }
      el.setAttribute('title', '')
    }
    observer.observe(el, {attributes:true, attributeFilter:['title','aria-label']})
    resize.observe(el)
    showTimer = window.setTimeout(() => {
      if (target !== el || !el.isConnected || !el.getClientRects().length) return stop()
      tip.textContent = text
      ;(el.closest('dialog[open]') || document.body).append(tip)
      if (el.getAttribute('aria-label') !== text && el.textContent?.trim() !== text) {
        el.setAttribute('aria-describedby', [el.getAttribute('aria-describedby'), tip.id].filter(Boolean).join(' '))
        described = true
      }
      tip.showPopover(); position()
    }, delay)
  }
  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch' || e.buttons) return
    if (tip.contains(e.target as Node)) {clearTimeout(leaveTimer); tip.removeAttribute('data-leaving'); return}
    const el = owner(e.target)
    if (el) begin(el, 340)
  }, options)
  document.addEventListener('pointerout', e => {
    if (!target || e.pointerType === 'touch') return
    if (owner(e.relatedTarget) === target || tip.contains(e.relatedTarget as Node | null)) return
    tip.setAttribute('data-leaving','')
    clearTimeout(leaveTimer); leaveTimer = window.setTimeout(stop, 110)
  }, options)
  document.addEventListener('focusin', e => {
    if (e.target instanceof Element && e.target.matches(':focus-visible')) begin(owner(e.target), 0)
  }, options)
  document.addEventListener('focusout', stop, options)
  document.addEventListener('pointerdown', stop, options)
  document.addEventListener('keydown', e => {if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) stop()}, options)
  document.addEventListener('scroll', stop, {...options, passive:true})
  window.addEventListener('resize', stop, options)
  window.addEventListener('blur', stop, options)
  return () => {controller.abort(); stop()}
}
