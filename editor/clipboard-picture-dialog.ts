import {usableClipboardPicture,type MissingPicture,type PictureOrder} from './clipboard-pictures'
// One dialog for the whole selection. It neither reads the OS clipboard in
// the background nor dereferences URLs. Each supplied image has an explicit
// slot; a second screenshot cannot silently replace another image.
export function askForPictures(slots:MissingPicture[],finish:(choice:File[]|'links'|null)=>void){
  const d=document.createElement('dialog');d.className='lmd-paste-pictures';d.setAttribute('aria-label','补全粘贴的图片')
  const heading=document.createElement('h2');heading.textContent='补全粘贴的图片'
  const note=document.createElement('p');note.textContent='部分图片只有地址，或格式无法直接导入。文字和排版已暂存；LocalMD 不会联网下载。可到来源处右键“复制图片”，返回后粘贴到对应位置，或选择本地图片。'
  const list=document.createElement('ol'),footer=document.createElement('footer'),msg=document.createElement('p');msg.setAttribute('role','status')
  const files:(File|undefined)[]=Array(slots.length).fill(undefined);let done=false
  function close(choice:File[]|'links'|null){if(done)return;done=true;d.close();d.remove();finish(choice)}
  const button=(label:string,act:()=>void)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=act;return b}
  const submit=button('插入完整图文',()=>{if(files.every(usable))close(files as File[])});submit.disabled=true
  function usable(f:File|undefined){return !!f&&usableClipboardPicture(f)}
  slots.forEach(({alt,link},i)=>{
    const row=document.createElement('li'),label=document.createElement('span'),state=document.createElement('span'),input=document.createElement('input')
    label.textContent=alt==='image'?'图片 '+(i+1):alt;if(link){label.title=link;const u=new URL(link);label.append(' · '+u.hostname+u.pathname.slice(-65))}
    input.type='file';input.hidden=true;input.accept='image/png,image/jpeg,image/webp,image/gif';input.setAttribute('aria-label','选择第 '+(i+1)+' 张图片文件')
    const choose=(f:File|undefined)=>{if(!usable(f)){msg.textContent='请选择或复制一张 PNG、JPEG、WebP 或 GIF 图片。';return}
      files[i]=f;state.textContent='已提供：'+f!.name;msg.textContent='';submit.disabled=!files.every(usable)}
    input.onchange=()=>{if(input.files?.length)choose(input.files[0])}
    const target=document.createElement('input');target.type='text';target.placeholder='在此按 Ctrl+V 粘贴复制的图片';target.setAttribute('aria-label','粘贴第 '+(i+1)+' 张图片');target.oninput=()=>{target.value=''}
    target.onpaste=e=>{e.preventDefault();e.stopPropagation();const fs=e.clipboardData?.files;choose(fs?.length===1?fs[0]:undefined)}
    state.textContent='待补充';state.className='paste-picture-state';const tools=document.createElement('div');tools.className='paste-picture-tools';tools.append(button('选择图片文件',()=>input.click()),input,target);row.append(label,state,tools);list.append(row)
  })
  footer.append(button('取消',()=>close(null)))
  if(slots.every(s=>!!s.link))footer.append(button('仅保留图片链接',()=>close('links')))
  footer.append(submit);d.append(heading,note,list,msg,footer);document.body.append(d)
  d.addEventListener('cancel',e=>{e.preventDefault();close(null)})
  d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close(null)}})
  d.showModal()
  return ()=>close(null)
}

export function askPictureOrder(count:number,finish:(o:PictureOrder|null)=>void){
  const d=document.createElement('dialog');d.className='lmd-paste-pictures';d.setAttribute('aria-label','选择图文顺序')
  const h=document.createElement('h2');h.textContent='选择图文顺序'
  const p=document.createElement('p');p.textContent='剪贴板包含文字和 '+count+' 张图片，但没有标出它们的排列位置。请选择本次的粘贴方式。'
  const f=document.createElement('footer');let done=false
  const close=(o:PictureOrder|null)=>{if(!done){done=true;d.close();d.remove();finish(o)}}
  for(const [label,order] of [['取消',null],['仅插入图片','pictures-only'],['图片在前','pictures-first'],['文字在前','text-first']] as const){
    const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>close(order);f.append(b)}
  d.oncancel=e=>{e.preventDefault();close(null)};d.append(h,p,f);document.body.append(d);d.showModal()
  return ()=>close(null)
}