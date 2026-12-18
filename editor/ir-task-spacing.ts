/**
 * Lute's IR DOM keeps the Markdown separator in the text node following a
 * real task checkbox, but its IR serializer emits that separator a second
 * time. Remove exactly the syntax separator on a disposable DOM copy. A
 * temporary text marker keeps a checkbox followed by emphasis/link/image
 * from being dropped by Lute's inline parser. Never trim user-authored space
 * or match task-looking text inside a fenced block.
 */
export function serializeIrTasks(markup:string, serialize:(value:string)=>string):string {
  if(!markup.includes('vditor-task'))return serialize(markup)
  const t=document.createElement('template');t.innerHTML=markup
  const after:Text[]=[]
  for(const cb of t.content.querySelectorAll('li.vditor-task > input[type=checkbox]:first-child, li.vditor-task > p:first-child > input[type=checkbox]:first-child')){
    const n=cb.nextSibling
    if(n instanceof Text && n.data.startsWith(' '))after.push(n)
  }
  if(!after.length)return serialize(markup)
  // Collision-check the DOM's text as well as the input (HTML escapes).
  const token='LMDTASKSEP'+crypto.randomUUID().replaceAll('-','').toUpperCase()
  if(markup.includes(token)||t.content.textContent?.includes(token))return serialize(markup)
  for(const n of after)n.replaceData(0,1,token)
  const marked=serialize(t.innerHTML)
  if(marked.split(token).length!==after.length+1)return serialize(markup)
  return marked.replaceAll(token,'')
}
