/** Explicit web links only; never resolve paths against the host's privileged origin. */
export function websiteAddress(raw:unknown):string|undefined {
  if(typeof raw!=='string'||!raw||raw.length>8192||/[\s\u0000-\u001f\u007f\\<>"\x60]/u.test(raw))return
  const input=/^https?:\/\/[^/]/i.test(raw)?raw:/^www\.[\w-]+(?:\.[\w-]+)+(?:[/?#:]|$)/i.test(raw)?'https://'+raw:undefined
  if(!input)return
  try{
    const url=new URL(input)
    if((url.protocol==='https:'||url.protocol==='http:')&&url.hostname&&!url.username&&!url.password)return url.href
  }catch{/* leave unknown or incomplete values alone */}
}

/** Shorthand applies only to plain heading names; never rewrite a local Markdown path or an explicit URI. */
export function authorLinkTarget(raw:string):string {
  const value=raw.trim()
  if(!value||value.startsWith('#'))return value
  if(websiteAddress(value))return /^www\./i.test(value)?'https://'+value:value
  if(/^[\p{L}\p{M}\p{N}_-]+(?: +[\p{L}\p{M}\p{N}_-]+)*$/u.test(value))return '#'+value.replace(/ +/g,'%20')
  return value
}
