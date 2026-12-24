/**
 * The IR serializer omits GFM's structural escape for a pipe inside an
 * inline-code element. Without that escape the next parse mistakes the
 * character for a column separator and may drop the following cell.
 * Only a disposable DOM copy is changed; real code text, its original
 * backslashes, and code outside tables are left alone.
 */
export function serializeIrTableCode(markup:string, serialize:(value:string)=>string):string {
  if (!markup.includes('<table') || !markup.includes('<code') || !markup.includes('|')) return serialize(markup)
  const t=document.createElement('template'); t.innerHTML=markup
  let changed=false
  for(const code of t.content.querySelectorAll('table td [data-type=code] > code, table th [data-type=code] > code')){
    const nodes=document.createTreeWalker(code,NodeFilter.SHOW_TEXT)
    for(let node=nodes.nextNode();node;node=nodes.nextNode()){
      const text=node as Text
      if(text.data.includes('|')){
        text.data=text.data.replaceAll('|','\\|')
        changed=true
      }
    }
  }
  return serialize(changed?t.innerHTML:markup)
}
