/**
 * Lute reparses a rich table as GFM even on a single keystroke. A new pipe
 * in plain cell text has no escape-node yet, so it would become a delimiter,
 * strand the caret WBR outside the cell and discard data in its last column.
 * Escape on the disposable serialization/spin input, never in the live DOM.
 */
function escapeCellText(value:string){
  return value.replaceAll('|',(_pipe:string,at:number)=>{
    let i=at
    while(i>0&&value[i-1]==='\\')i--
    return (at-i)%2?'|':'\\|'
  })
}

export function serializeTablePipes(markup:string, serialize:(value:string)=>string, ir:boolean):string {
  if (!markup.includes('<table') || !markup.includes('|')) return serialize(markup)
  const t=document.createElement('template');t.innerHTML=markup
  let changed=false
  for(const cell of t.content.querySelectorAll('td,th')){
    const nodes=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT)
    for(let n=nodes.nextNode();n;n=nodes.nextNode()){
      const text=n as Text,el=text.parentElement
      if(!text.data.includes('|') || !el)continue
      // IR code text has no structural table escape either (even when its
      // literal text contains backslashes). WYS already encodes code spans.
      const code=el.closest('code')
      if(code){
        if(!ir||!code.matches('[data-type=code] > code'))continue
      }else if(el.closest('[data-type=backslash],.vditor-ir__marker,[data-type=html-entity],[data-type=html-inline],[data-type=html-block],[data-type=inline-math],.vditor-ir__preview,.vditor-wysiwyg__preview'))continue
      const original=text.data
      text.data=code?original.replaceAll('|','\\|'):escapeCellText(original)
      if(original!==text.data)changed=true
    }
  }
  return serialize(changed?t.innerHTML:markup)
}
