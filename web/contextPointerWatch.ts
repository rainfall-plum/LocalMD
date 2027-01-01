/** Ownership of the existing opaque-frame context pointer sampler.
 * A menu may open during another menu's cleanup (React effects, focus changes);
 * releasing an old lease must not turn off a newer menu's authenticated watch.
 */
export type ContextPointerSample = {watch:number;x:number;y:number;buttons:number;time:number}
const owners = new WeakMap<HTMLIFrameElement,number>()
let serial = 0

export function watchContextPointer(frame:HTMLIFrameElement,onSample:(sample:ContextPointerSample)=>void):()=>void {
  const watch=++serial
  owners.set(frame,watch)
  const receive=(event:Event)=>{
    const sample=(event as CustomEvent<ContextPointerSample>).detail
    if(owners.get(frame)!==watch||!frame.isConnected||sample?.watch!==watch)return
    onSample(sample)
  }
  frame.addEventListener('localmd:context-pointer',receive)
  frame.dispatchEvent(new CustomEvent('localmd:context-watch',{detail:watch}))
  return ()=>{
    frame.removeEventListener('localmd:context-pointer',receive)
    if(owners.get(frame)!==watch)return
    owners.delete(frame)
    frame.dispatchEvent(new CustomEvent('localmd:context-watch',{detail:0}))
  }
}
