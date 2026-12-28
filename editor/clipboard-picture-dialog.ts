import {captureClipboard,rasterPicture,supplementalPicture} from './clipboard-input'
import {usableClipboardPicture,type MissingPicture,type PictureOrder} from './clipboard-pictures'
// Only load small, dimension-verified static candidates into the thumbnail
// gallery. Larger or animated images remain selectable by filename/number;
// the server's original full-image decoder is still the upload authority.
async function previewPixels(file:File){
  if(file.size>2*1024*1024)return 0
  try{
    const b=new Uint8Array(await file.slice(0,65536).arrayBuffer()),v=new DataView(b.buffer)
    let w=0,h=0
    if(file.type==='image/png'&&b.length>=24&&b[12]===73&&b[13]===72&&b[14]===68&&b[15]===82){
      w=v.getUint32(16);h=v.getUint32(20)
      let staticPng=false
      for(let i=8;i+8<=b.length;){
        const length=v.getUint32(i),tag=String.fromCharCode(...b.subarray(i+4,i+8))
        if(tag==='acTL')return 0
        if(tag==='IDAT'){staticPng=true;break}
        if(i+12+length>b.length)break
        i+=12+length
      }
      if(!staticPng)return 0
    }else if(file.type==='image/jpeg'&&b.length>=12&&b[0]===255&&b[1]===216){
      let i=2
      while(i+4<b.length&&b[i]===255){
        while(i<b.length&&b[i]===255)i++
        const marker=b[i++]
        if(marker===0xda||marker===0xd9||i+2>b.length)break
        if(marker===0x01||marker>=0xd0&&marker<=0xd8)continue
        const length=v.getUint16(i)
        if(length<2||i+length>b.length)break
        if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)&&length>=7){
          h=v.getUint16(i+3);w=v.getUint16(i+5);break
        }
        i+=length
      }
    }
    const pixels=w*h
    return w>0&&h>0&&pixels<=2_000_000?pixels:0
  }catch{return 0}
}
// One dialog for the whole selection. It neither reads the OS clipboard in
// the background nor dereferences URLs. Each supplied image has an explicit
// slot; a second screenshot cannot silently replace another image.
export function askForPictures(slots:MissingPicture[],finish:(choice:File[]|'links'|'text'|null)=>void,candidates:File[]=[],hasText=false){
  const d=document.createElement('dialog');d.className='lmd-paste-pictures';d.setAttribute('aria-label','补全粘贴的图片')
  const heading=document.createElement('h2');heading.textContent='补全粘贴的图片'
  const note=document.createElement('p');note.textContent='部分图片只有地址，或格式无法直接导入。文字和排版已暂存；LocalMD 不会联网下载。可到来源处右键“复制图片”，返回后粘贴到对应位置，或选择本地图片。'
  const list=document.createElement('ol'),footer=document.createElement('footer'),msg=document.createElement('p');msg.setAttribute('role','status')
  const files:(File|undefined)[]=Array(slots.length).fill(undefined);let done=false
  const previews:string[]=[]
  function close(choice:File[]|'links'|'text'|null){if(done)return;done=true;previews.forEach(url=>URL.revokeObjectURL(url));d.close();d.remove();finish(choice)}
  const button=(label:string,act:()=>void)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=act;return b}
  const submit=button('插入完整图文',()=>{if(files.every(usable))close(files as File[])});submit.disabled=true
  function usable(f:File|undefined){return !!f&&usableClipboardPicture(f)}
  if(candidates.length){
    note.textContent='无法确定图片和文字的对应位置。请按下方编号为各处选图，也可以另选文件或单独复制图片。不会联网下载。'
    const gallery=document.createElement('div');gallery.className='paste-picture-gallery'
    let pixelBudget=8_000_000
    candidates.forEach((file,i)=>{
      const item=document.createElement('span'),label=document.createElement('span')
      label.textContent='图片 '+(i+1);item.title=file.name;item.append(label);gallery.append(item)
      void previewPixels(file).then(pixels=>{
        if(done||!pixels||pixels>pixelBudget){if(!done)label.append(' · '+file.name+' · 无预览');return}
        pixelBudget-=pixels
        const preview=document.createElement('img'),src=URL.createObjectURL(file);previews.push(src)
        preview.alt='候选图片 '+(i+1);preview.src=src;item.prepend(preview)
      })
    })
    d.append(heading,note,gallery)
  }
  slots.forEach(({alt,link},i)=>{
    const row=document.createElement('li'),label=document.createElement('span'),state=document.createElement('span'),input=document.createElement('input')
    label.textContent=alt==='image'?'图片 '+(i+1):alt;if(link){label.title=link;const u=new URL(link);label.append(' · '+u.hostname+u.pathname.slice(-65))}
    input.type='file';input.hidden=true;input.accept='image/png,image/jpeg,image/webp,image/gif';input.setAttribute('aria-label','选择第 '+(i+1)+' 张图片文件')
    const choose=(f:File|undefined)=>{if(!usable(f)){msg.textContent='请选择或复制一张 PNG、JPEG、WebP 或 GIF 图片。';return}
      files[i]=f;state.textContent='已提供：'+f!.name;msg.textContent='';submit.disabled=!files.every(usable)}
    let version=0
    const supply=async (pending:Promise<File|undefined>)=>{
      const token=++version;files[i]=undefined;submit.disabled=true;state.textContent='正在检查图片'
      const f=await pending.catch(()=>undefined)
      if(done||version!==token)return
      state.textContent='待补充';choose(f)
    }
    input.onchange=()=>{if(input.files?.length)void supply(rasterPicture(input.files[0]))}
    const target=document.createElement('input');target.type='text';target.placeholder='在此按 Ctrl+V 粘贴复制的图片';target.setAttribute('aria-label','粘贴第 '+(i+1)+' 张图片');target.oninput=()=>{target.value=''}
    target.onpaste=e=>{e.preventDefault();e.stopPropagation();if(e.clipboardData)void supply(supplementalPicture(captureClipboard(e.clipboardData)))}
    state.textContent='待补充';state.className='paste-picture-state';const tools=document.createElement('div');tools.className='paste-picture-tools';if(candidates.length){
      const select=document.createElement('select');select.setAttribute('aria-label','第 '+(i+1)+' 处使用的图片')
      select.add(new Option('从剪贴板选图',''))
      candidates.forEach((_,j)=>select.add(new Option('图片 '+(j+1),String(j))))
      select.onchange=()=>{version++;files[i]=undefined;submit.disabled=true;state.textContent='待补充'
        if(select.value!==''){choose(candidates[Number(select.value)]);state.textContent='已选图片 '+(Number(select.value)+1)}}
      input.addEventListener('change',()=>{select.value=''})
      target.addEventListener('paste',()=>{select.value=''})
      tools.append(select)
    }
    tools.append(button('选择图片文件',()=>input.click()),input,target);row.append(label,state,tools);list.append(row)
  })
  footer.append(button('取消',()=>close(null)))
  if(hasText)footer.append(button('仅粘贴文字',()=>close('text')))
  if(slots.every(s=>!!s.link))footer.append(button('仅保留图片链接',()=>close('links')))
  footer.append(submit);if(!candidates.length)d.append(heading,note);d.append(list,msg,footer);document.body.append(d)
  d.addEventListener('cancel',e=>{e.preventDefault();close(null)})
  d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close(null)}})
  d.showModal()
  return ()=>close(null)
}

export function askPictureOrder(count:number,finish:(o:PictureOrder|'text'|null)=>void,hasText=true,warning=''){
  const d=document.createElement('dialog');d.className='lmd-paste-pictures';d.setAttribute('aria-label','选择图文顺序')
  const h=document.createElement('h2');h.textContent='选择图文顺序'
  const p=document.createElement('p');p.textContent='剪贴板包含文字和 '+count+' 张图片，但没有标出它们的排列位置。请选择本次的粘贴方式。'
  if(warning)p.textContent=warning
  const f=document.createElement('footer');let done=false
  const close=(o:PictureOrder|'text'|null)=>{if(!done){done=true;d.close();d.remove();finish(o)}}
  for(const [label,order] of [['取消',null],['仅粘贴文字','text'],['仅插入图片','pictures-only'],['图片在前','pictures-first'],['文字在前','text-first']] as const){
    if(order==='text'&&!hasText||order&&order!=='text'&&(!count||!hasText&&order!=='pictures-only'))continue
    const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>close(order);f.append(b)}
  d.oncancel=e=>{e.preventDefault();close(null)};d.append(h,p,f);document.body.append(d);d.showModal()
  return ()=>close(null)
}

export function askPictureExtras(count:number,hasText:boolean,rejected:boolean,finish:(choice:'layout'|'before'|'after'|'text'|null)=>void){
  const d=document.createElement('dialog');d.className='lmd-paste-pictures';d.setAttribute('aria-label','确认额外剪贴板内容')
  const h=document.createElement('h2');h.textContent='确认额外剪贴板内容'
  const p=document.createElement('p');p.textContent=(count?'还有 '+count+' 张图片无法与现有图文排版一一对应。可保留原排版，或将额外图片放在前面或后面。':'有附件无法安全识别为图片。')+(rejected&&count?' 部分附件格式不支持。':'')+' 不会联网下载或修改其他文件。'
  const f=document.createElement('footer');let done=false
  const close=(choice:'layout'|'before'|'after'|'text'|null)=>{if(!done){done=true;d.close();d.remove();finish(choice)}}
  for(const [label,choice] of [['取消',null],['仅粘贴文字','text'],['额外图片在前','before'],['额外图片在后','after'],['仅保留已识别图文','layout']] as const){
    if(choice==='text'&&!hasText||(choice==='before'||choice==='after')&&!count)continue
    const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>close(choice);f.append(b)
  }
  d.oncancel=e=>{e.preventDefault();close(null)};d.append(h,p,f);document.body.append(d);d.showModal()
  return ()=>close(null)
}