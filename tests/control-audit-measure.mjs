// Measured inside each actual browsing context. CSS pixels, no DOM/CSS mutation.
export function measure() {
 const round=v=>Math.round(v*100)/100, rect=r=>[r.x,r.y,r.width,r.height].map(round), box=e=>e.getBoundingClientRect(), css=e=>getComputedStyle(e);
 const win=[innerWidth,innerHeight], visible=e=>e.getClientRects().length&&css(e).visibility==='visible'&&css(e).display!=='none';
 const selector=e=>{if(e.id)return '#'+CSS.escape(e.id);const prefix=e.closest('.tab,.banner,.document-bar,.panel-header,.panel-primary,.panel-secondary,.version-list,.recent,.tree-body,.gallery,.vditor-toolbar__item,.lmd-outline-head,.layout-menu,.toast-actions')?.classList[0];return (prefix?'.'+prefix+' ':'')+e.tagName.toLowerCase()+[...e.classList].slice(0,2).map(c=>'.'+CSS.escape(c)).join('')+(e.dataset.type?'[data-type="'+e.dataset.type+'"]':'')};
 const modal=document.querySelector('dialog[open]'), drawer=document.querySelector('main[inert]'), menu=document.querySelector('.layout-menu'), root=modal||document;
 const hasName=e=>!!e.closest('[title]:not([title=""]),[aria-label]:not([aria-label=""]),[aria-labelledby]');
 const controls=[],text=[],issues=[],scrollers=[],layers=[];
 for(const el of root.querySelectorAll('button,[role=button],input:not([type=hidden]),select,textarea,[role=menuitem],[role=menuitemcheckbox],[tabindex="0"],.vditor-icon,[role=option]')){
   if(!visible(el)||el.closest('[inert]')||el.matches('.shade'))continue;
   const target=el.matches('input[type=radio],input[type=checkbox]')&&el.labels?.[0]||el,r=box(target),s=css(el);if(!r.width||!r.height)continue;
   const key=selector(el),name=(el.getAttribute('aria-label')||el.title||el.getAttribute('placeholder')||el.innerText||'').trim().slice(0,120);
   const inView=r.right>0&&r.bottom>0&&r.x<win[0]&&r.y<win[1];
   const c={key,name,rect:rect(r),self:rect(box(el)),scroll:[el.scrollWidth,el.clientWidth,el.scrollHeight,el.clientHeight],style:[s.display,s.fontSize,s.lineHeight,s.padding,s.borderRadius,s.alignItems],disabled:el.matches(':disabled'),inView,range:[],hit:[]};
   const add=(reason,value)=>issues.push({key,name,reason,value}); const onLayer=(!menu||menu.contains(el))&&(!drawer||el.closest('aside'));
   if(el.matches('button,input,select,textarea,[role=button],.vditor-icon')&&(r.width<23.99||r.height<23.99))add('target<24',rect(r));
   const svg=el.querySelector(':scope>svg');if(svg&&el.matches('button.icon,.vditor-toolbar__item>button,.expand,.selector button')&&!el.innerText.trim()){
      const i=box(svg);c.icon=[round(i.x+i.width/2-(r.x+r.width/2)),round(i.y+i.height/2-(r.y+r.height/2)),round(i.width),round(i.height)];
      if(i.width>0&&el.matches('.icon,.vditor-toolbar__item>button,.selector button')&&Math.abs(r.width-r.height)>.35)add('icon-not-square',rect(r));
      if(i.width>0&&(Math.abs(c.icon[0])>1.01||Math.abs(c.icon[1])>1.01))add('icon-center',c.icon);
   }
   if(inView&&onLayer&&!el.matches(':disabled')&&s.pointerEvents!=='none'){
     for(const [x,y] of [[.5,.5],[.15,.5],[.85,.5]]){
       const a=r.left+r.width*x,b=r.top+r.height*y,h=document.elementFromPoint(a,b); c.hit.push(h===target||target.contains(h)||!!h?.closest('label')?.contains(el));
     }
     if(!c.hit.some(Boolean)&&r.x>=0&&r.right<=innerWidth&&r.y>=0&&r.bottom<=innerHeight){const h=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);c.obstructor=h&&selector(h);if(h&&!el.closest('.tree-body,.tabs,.recent-items,.dialog-content,.version-list,.layout-menu,#lmd-outline nav')&&Number(css(el).opacity)>0)add('covered',c.obstructor)}
   }
   const clip=[];for(let par=el.parentElement;par&&par!==document.documentElement;par=par.parentElement){let ps=css(par);if(!/(hidden|clip|scroll|auto)/.test(ps.overflowX+' '+ps.overflowY))continue;
    const pr=box(par);if(r.x<pr.x-1||r.right>pr.right+1||r.y<pr.y-1||r.bottom>pr.bottom+1)clip.push([selector(par),ps.overflowX,ps.overflowY,rect(pr)]);}
   if(clip.length)c.clippedBy=clip;
   const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n;while(n=walker.nextNode()){if(!n.textContent.trim()||!visible(n.parentElement)||n.parentElement.closest('svg,select'))continue;const range=new Range();range.selectNodeContents(n);
     const rr=[...range.getClientRects()].filter(a=>a.width&&a.height);if(!rr.length)continue;c.range.push([n.textContent.trim().slice(0,64),...rr.slice(0,3).map(rect)]);
     const out=rr.some(t=>t.left<r.x-1||t.right>r.right+1||t.top<r.y-1||t.bottom>r.bottom+1);const trunc=n.parentElement.closest('.truncate,.result-text,.panel-subtitle,.gallery-path')||css(n.parentElement).textOverflow==='ellipsis';
     let scrolled=false;
     if(out&&el.matches('pre[tabindex]')&&/auto|scroll/.test(s.overflowY)&&el.scrollHeight>el.clientHeight&&rr.every(t=>t.left>=r.left-1&&t.right<=r.right+1)){
       const old=el.scrollTop;el.scrollTo({top:el.scrollHeight,behavior:'instant'});const max=el.scrollTop;const last=range.getClientRects()[range.getClientRects().length-1];
       // A paragraph may start several viewports earlier; its end must lie within the complete scroll extent, not hidden beyond it.
       scrolled=max>=el.scrollHeight-el.clientHeight-1&&!!last&&last.bottom<=r.bottom+1;
       c.scrollProbe={axis:'y',max,lastBottom:last?.bottom,boxBottom:r.bottom,reachable:scrolled};el.scrollTo({top:old,behavior:'instant'});
     }
     if(out&&!scrolled&&!(trunc&&hasName(n.parentElement)))add('text-outside-control',c.range.at(-1));
   }
   controls.push(c);
 }
 const sel='.panel-subtitle,.panel-context,.panel-heading h2,.panel-details dd,.gallery-path,.status>span,.toast-message>span,.breadcrumb .truncate,.file-row .truncate,.folder-row .truncate,.tab-name .truncate,.root-info code,.empty>code,.menu-caption,.panel-action-detail,.search-heading,.banner,.watch-warning,.empty p';
 for(const el of root.querySelectorAll(sel)){if(!visible(el))continue;const r=box(el),ra=new Range();ra.selectNodeContents(el);const rs=[...ra.getClientRects()].filter(q=>q.width&&q.height);
 const s=css(el),over=el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1;
 const named=hasName(el);text.push({key:selector(el),value:el.innerText.slice(0,90),rect:rect(r),range:rect(ra.getBoundingClientRect()),scroll:[el.scrollWidth,el.clientWidth,el.scrollHeight,el.clientHeight],overflow:over,named});
 if(over&&!named&&(s.overflowX==='hidden'||s.overflowY==='hidden'))issues.push({key:selector(el),name:el.innerText.slice(0,60),reason:'silent-text-clip',value:rect(r)});
 }
 for(const el of root.querySelectorAll('.dialog-content,.version-list,.tabs,.tree-body,.layout-menu,.gallery-preview,.recent-items,#lmd-outline nav')){
   if(!visible(el))continue;const x=el.scrollLeft,y=el.scrollTop;el.scrollTo({top:el.scrollHeight,left:el.scrollWidth,behavior:'instant'});scrollers.push({key:selector(el),rect:rect(box(el)),extents:[el.scrollWidth,el.clientWidth,el.scrollHeight,el.clientHeight],max:[el.scrollLeft,el.scrollTop]});el.scrollTo({left:x,top:y,behavior:'instant'});
 }
 for(const el of root.querySelectorAll('dialog[open],.layout-menu,.workspace-toast,.panel-footer,.panel-close,.panel-primary button,.panel-secondary button')){
  if(!visible(el))continue;const r=box(el);if(r.x< -1||r.y< -1||r.right>innerWidth+1||r.bottom>innerHeight+1)issues.push({key:selector(el),reason:'panel/control-outside-viewport',value:rect(r)})}
 for(const e of [...document.querySelectorAll('dialog[open],.layout-menu,.workspace-toast,.shade,.sidebar,#lmd-outline,#lmd-zoom,.vditor-toolbar__item > .vditor-hint')]){if(!visible(e))continue;const b=box(e);if(e.matches('.sidebar')&&!drawer)continue;
   const x=e.matches('.shade')?Math.max(0,innerWidth-3):Math.min(innerWidth-1,b.x+b.width/2),y=Math.min(innerHeight-1,b.y+b.height/2),h=document.elementFromPoint(x,y);
   layers.push({key:selector(e),rect:rect(b),z:css(e).zIndex,point:[round(x),round(y)],owner:h&&selector(h),hit:!!h&&(e===h||e.contains(h))});
   if(!e.matches('.shade,.sidebar')&&(b.left< -1||b.right>innerWidth+1||b.top< -1||b.bottom>innerHeight+1))issues.push({key:selector(e),reason:'floating-layer-outside',value:rect(b)});
 }
 const top=document.querySelector('.top-controls');if(top&&!modal&&!drawer&&visible(top)){
 const h=top.querySelector(':scope > button[aria-label="版本历史"]'),m=top.querySelector('.more-wrap > button');
 if(h&&m){const a=box(h),b=box(m),dy=Math.abs(a.y+a.height/2-b.y-b.height/2);
 if(dy>1.01)issues.push({key:'.top-controls .more-wrap',reason:'sibling-control-row-drift',value:[rect(a),rect(b),round(dy)]});}
 }
 const dw=document.documentElement.scrollWidth;if(dw>innerWidth+1)issues.push({key:'html',reason:'page-overflow-x',value:[dw,innerWidth]});
 return {win,dpr:devicePixelRatio,pageScale:visualViewport?.scale,mode:document.documentElement.dataset.mode||null,controls,text,issues,scrollers,layers};
}