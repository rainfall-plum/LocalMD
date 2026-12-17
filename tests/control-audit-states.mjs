// DevTools pseudo-classes exercise the real renderer without firing destructive clicks.
// These checks complement the physical mouse/keyboard workflow in control-audit.mjs.
export async function checkStates(page, frames, state){
 const result=[];
 for(const [fi,f] of frames.entries()){
  const tag='probe'+fi+'-';const sample=({tag,init})=>{
    const panel=document.querySelector('dialog[open]'),menu=document.querySelector('.layout-menu'),drawer=document.querySelector('main[inert]'),root=panel||menu||(drawer?document.querySelector('aside'):document)||document;
    let all=init?[...root.querySelectorAll('button,[role=button],input:not([type=hidden]),textarea,select,[role=menuitem],[role=menuitemcheckbox],.vditor-icon')]:[...document.querySelectorAll('[data-control-audit-probe^="'+tag+'"]')];
    const list=[];for(const el of all){if(!el.getClientRects().length||el.matches(':disabled,.shade')||el.closest('[inert]')||getComputedStyle(el).visibility!=='visible')continue;
      const r=el.getBoundingClientRect();if(!r.width||!r.height)continue;if(init)el.dataset.controlAuditProbe=tag+list.length;
      list.push({id:el.dataset.controlAuditProbe,label:el.getAttribute('aria-label')||el.title||el.innerText?.trim().slice(0,50)||el.tagName,
       rect:[r.left,r.top,r.width,r.height].map(n=>Math.round(n*100)/100),outline:[getComputedStyle(el).outlineWidth,getComputedStyle(el).outlineOffset]})}return list};
  let client;try{
   const def=await f.evaluate(sample,{tag,init:true});if(!def.length)continue;
   try{client=await page.context().newCDPSession(f)}catch{client=await page.context().newCDPSession(page)}
   await client.send('DOM.enable');await client.send('CSS.enable');const {root}=await client.send('DOM.getDocument',{depth:-1,pierce:true});
   const found=new Map;function walk(n){const a=n.attributes||[];for(let i=0;i<a.length;i+=2){if(a[i]==='data-control-audit-probe'&&a[i+1].startsWith(tag))found.set(a[i+1],n.nodeId)}for(const c of n.children||[])walk(c);if(n.contentDocument)walk(n.contentDocument);for(const c of n.shadowRoots||[])walk(c)}walk(root);
   const ids=[...found.values()], readings={};for(const [key,classes] of [['hover',['hover']],['focus',['focus','focus-visible']],['active',['active','hover']]]){
     await Promise.all(ids.map(nodeId=>client.send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:classes})));
     const vals=await f.evaluate(sample,{tag,init:false});readings[key]=vals.filter(v=>found.has(v.id)).map(v=>[v.id,v.rect,v.outline]);
   }
   await Promise.all(ids.map(nodeId=>client.send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]})));
   result.push({frame:fi,base:def,readings,covered:found.size,eligible:def.length,untested:def.filter(v=>!found.has(v.id)).map(v=>v.id)})
  }catch(e){result.push({frame:fi,error:String(e.message).slice(0,120),state})}finally{await client?.detach().catch(()=>{});await f.evaluate(tag=>{for(const e of document.querySelectorAll('[data-control-audit-probe^="'+tag+'"]'))delete e.dataset.controlAuditProbe},tag).catch(()=>{})}
 }
 return result
}