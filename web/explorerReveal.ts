import { api } from './api'

// Observe only the trusted page that issued this click, and only until this
// one request finishes. No OS keyboard hooks; no input details leave the tab.
export function watchRevealIntent(event: MouseEvent) {
  const origin = location.href
  const start = performance.now()
  let valid = event.isTrusted && document.hasFocus() && document.visibilityState === 'visible'
  const listeners = new AbortController()
  const options = {capture:true, passive:true, signal:listeners.signal}
  function invalidate(){valid=false}
  for(const name of ['pointerdown','keydown','wheel','scroll','touchstart','contextmenu','dragstart','pagehide','blur','popstate','hashchange'])
    window.addEventListener(name, invalidate, {...options, capture:name!=='blur'})
  document.addEventListener('visibilitychange',invalidate,options)
  // Removing the context-menu button may emit a bubbling pointerout with
  // no relatedTarget. Only leaving the document surface should cancel.
  document.documentElement.addEventListener('pointerleave',invalidate,{...options,capture:false})
  window.addEventListener('pointerover',e=>{if(e.target instanceof HTMLIFrameElement)invalidate()},options)
  window.addEventListener('pointermove',e=>{
    if(e.buttons!==0 || event.detail===0 || Math.hypot(e.clientX-event.clientX,e.clientY-event.clientY)>24)invalidate()
  },options)
  return {
    current:()=>valid && performance.now()-start<=5000 && document.hasFocus() && document.visibilityState==='visible' && location.href===origin,
    close:()=>{invalidate();listeners.abort()}
  }
}
export async function revealLibraryEntry(event: MouseEvent, root:string, source:string, expectedDocId?:string, expectedFolderId?:string) {
  const intent=watchRevealIntent(event)
  try {
    const result=await api<{confirm?:string}>('/library/files','POST',{action:'reveal',root,source,expectedDocId,expectedFolderId,...(intent.current()?{presentationCheck:true}:{})})
    if(result.confirm)await api('/library/confirm-explorer','POST',{token:result.confirm,allow:intent.current()})
  } finally {intent.close()}
}
