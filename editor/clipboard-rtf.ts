// Accept only embedded, hex-encoded PNG/JPEG pictures in the optional RTF
// flavor of a *user paste*. Never resolve a file name, URL, OLE object or
// linked picture. An ambiguous structure rejects the whole flavor (not a
// shortened list that might substitute the wrong picture at an HTML slot).
const maxChars=16*1024*1024, maxBytes=8*1024*1024, maxPictures=64
const ignored=new Set(['fonttbl','colortbl','stylesheet','listtable','listoverridetable',
  'info','header','headerl','headerr','footer','footerl','footerr','footnote','generator',
  'filetbl','xmlnstbl','datastore','themedata','colorschememapping'])
type Scope={type:'body'|'skip'|'pict'|'shape'; first:boolean; star:boolean; lastShape:boolean;
  start:number;end:number;digits:number;kind?:'png'|'jpeg'; before:number}
const hex=(c:number)=>c>=48&&c<=57?c-48:c>=65&&c<=70?c-55:c>=97&&c<=102?c-87:-1
const letter=(c:number)=>(c>=65&&c<=90)||(c>=97&&c<=122)
const white=(c:number)=>c===32||c===9||c===10||c===13
function signature(b:Uint8Array,kind:'png'|'jpeg'){
  if(kind==='jpeg')return b.length>=12&&b[0]===255&&b[1]===216&&b[2]===255&&
    b[b.length-2]===255&&b[b.length-1]===217
  return b.length>=45&&[137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82].every((v,i)=>b[i]===v)&&
    [0,0,0,0,73,69,78,68,174,66,96,130].every((v,i)=>b[b.length-12+i]===v)
}
export function clipboardRtfImages(rtf:string,skipDamaged?:()=>void):File[]{
  if(!rtf||rtf.length>maxChars||!rtf.startsWith('{\\rtf1')||!rtf.includes('\\pict'))return []
  const stack:Scope[]=[], pictures:Scope[]=[]
  let total=0,closed=false
  for(let i=0;i<rtf.length;){
    const c=rtf.charCodeAt(i++),s=stack.at(-1)
    if(white(c))continue
    if(closed)return []
    if(c===123){ // {
      if(stack.length>=96||s?.type==='pict'&&s.start>=0)return []
      stack.push({type:s?.type==='skip'?'skip':'body',first:true,star:false,lastShape:false,
        start:-1,end:0,digits:0,before:pictures.length});continue
    }
    if(!s)return []
    if(c===125){ // }
      stack.pop()
      if(s.type==='pict'){
        if(!s.kind||!s.digits||s.digits%2||pictures.length>=maxPictures)return []
        pictures.push(s)
      }
      if(s.type==='shape'&&pictures.length!==s.before+1)return []
      const parent=stack.at(-1)
      if(parent)parent.lastShape=s.type==='shape'
      else closed=true
      continue
    }
    if(c===92){ // backslash (escaped braces are literal, not groups)
      if(i>=rtf.length)return []
      const start=i,n=rtf.charCodeAt(i++)
      if(!letter(n)){
        if(n===42&&s.first){s.star=true;continue}
        if(n===39){if(i+2>rtf.length||hex(rtf.charCodeAt(i))<0||hex(rtf.charCodeAt(i+1))<0)return [];i+=2}
        if(s.type==='pict')return []
        s.first=false;s.lastShape=false;continue
      }
      while(i<rtf.length&&letter(rtf.charCodeAt(i)))i++
      const word=rtf.slice(start,i)
      if(rtf.charCodeAt(i)===45)i++
      while(rtf.charCodeAt(i)>=48&&rtf.charCodeAt(i)<=57)i++
      if(rtf.charCodeAt(i)===32)i++
      // Binary data may itself contain braces; don't parse past a bin run.
      if(word==='bin')return []
      if(s.type==='skip')continue
      const parent=stack.at(-2)
      if(s.first){
        s.first=false
        if(parent?.type==='pict'){
          if(word!=='blipuid'&&word!=='picprop')return []
          s.type='skip';continue
        }
        if(word==='shppict'){s.type='shape';continue}
        if(word==='nonshppict'){
          if(!parent?.lastShape)return []
          s.type='skip';continue
        }
        if(word==='pict'){s.type='pict';continue}
        if(s.star||ignored.has(word)){s.type='skip';continue}
      }
      if(word==='pict'||word==='object'||word==='objdata'||word==='v')return []
      if(s.type==='pict'){
        if(s.start>=0)return []
        if(word==='pngblip'||word==='jpegblip'){
          if(s.kind)return []
          s.kind=word==='pngblip'?'png':'jpeg'
        }else if(!/^(?:picw|pich|picwgoal|pichgoal|picscalex|picscaley|piccropl|piccropr|piccropt|piccropb|bliptag|blipupi|picscaled)$/.test(word))return []
      }
      s.lastShape=false;continue
    }
    s.first=false;s.lastShape=false
    if(s.type==='pict'){
      if(!s.kind||hex(c)<0)return []
      if(s.start<0)s.start=i-1
      // Hex data is by far the largest part of the flavor. Consume the
      // entire run here instead of re-dispatching the RTF stack for each byte.
      let digits=1
      while(i<rtf.length){
        const n=rtf.charCodeAt(i)
        if(hex(n)>=0)digits++
        else if(!white(n))break
        i++
      }
      total+=digits;if(total>2*maxBytes)return []
      s.end=i;s.digits+=digits
    }
  }
  if(!closed||stack.length||!pictures.length)return []
  const out:File[]=[]
  for(const p of pictures){
    const buf=new Uint8Array(p.digits/2);let high=-1,j=0
    for(let i=p.start;i<p.end;i++){
      const digit=hex(rtf.charCodeAt(i));if(digit<0)continue
      if(high<0)high=digit;else{buf[j++]=(high<<4)|digit;high=-1}
    }
    if(!signature(buf,p.kind!)){
      // With a validated group boundary, other embedded raster bytes remain
      // usable as independent blocks, never as positional replacements.
      if(skipDamaged){skipDamaged();continue}
      return []
    }
    out.push(new File([buf],'clipboard.'+(p.kind==='jpeg'?'jpg':'png'),{type:'image/'+p.kind}))
  }
  return out
}
