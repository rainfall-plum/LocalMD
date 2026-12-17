/** Local aliases are explicit; no auto-detection or network grammar loading. */
const aliases: Record<string,string> = {
  'c++':'cpp','c#':'csharp',cs:'csharp',h:'c',hpp:'cpp',
  js:'javascript',ts:'typescript',py:'python',rb:'ruby',rs:'rust',golang:'go',
  sh:'bash',zsh:'bash',ps1:'powershell',pwsh:'powershell',yml:'yaml',
  htm:'xml',html:'xml',svg:'xml',kt:'kotlin',kts:'kotlin',txt:'plaintext',text:'plaintext',
}
const groups: Array<[string,Array<[string,string]>]> = [
 ['常用编程语言',[['c','C'],['cpp','C++'],['csharp','C#'],['python','Python'],['javascript','JavaScript'],['jsx','JSX'],['typescript','TypeScript'],['tsx','TSX'],['java','Java'],['go','Go'],['rust','Rust'],['kotlin','Kotlin'],['swift','Swift'],['php','PHP'],['ruby','Ruby'],['lua','Lua'],['dart','Dart']]],
 ['脚本与查询',[['bash','Bash / Shell 脚本'],['powershell','PowerShell'],['shell','Shell 终端记录'],['sql','SQL'],['r','R']]],
 ['标记与配置',[['html','HTML'],['xml','XML / SVG'],['css','CSS'],['scss','SCSS'],['json','JSON'],['yaml','YAML'],['toml','TOML'],['ini','INI'],['markdown','Markdown'],['dockerfile','Dockerfile'],['makefile','Makefile'],['diff','Diff']]],
]
export const grammarFor=(tag:string)=>Object.hasOwn(aliases,tag)?aliases[tag]:tag
export function languagePicker(input:HTMLInputElement,target:HTMLElement){
  const wrap=input.parentElement!
  if(wrap.querySelector('select'))return
  const current=Array.from(target.querySelector(':scope > pre > code')?.classList??[]).find(x=>x.startsWith('language-'))?.slice(9)??input.value
  input.value=current
  const select=document.createElement('select')
  select.className='lmd-code-rule';select.setAttribute('aria-label','代码语言')
  function option(parent:HTMLElement,value:string,label:string){
    const o=document.createElement('option');o.value=value;o.textContent=label;parent.append(o);return o
  }
  option(select,'','无标签（纯文本）')
  const known=new Set<string>([''])
  for(const [label,items] of groups){
    const g=document.createElement('optgroup');g.label=label
    for(const [value,name] of items){known.add(value);option(g,value,name)}
    select.append(g)
  }
  const extra=(window as Window & {hljs?:{listLanguages:()=>string[]}}).hljs?.listLanguages()??[]
  const other=document.createElement('optgroup');other.label='其他离线语法'
  for(const value of [...extra].sort()){if(known.has(value))continue;known.add(value);option(other,value,value)}
  if(other.childElementCount)select.append(other)
  if(current&&!known.has(current)){option(select,current,current+'（原标签）')}
  const custom=option(select,'@custom','手动输入标签…')
  select.value=current
  input.setAttribute('aria-label','手动输入代码语言')
  input.hidden=true
  wrap.dataset.lmdLanguagePicker='yes'
  wrap.insertBefore(select,input)
  select.addEventListener('change',()=>{
    if(select.selectedOptions[0]===custom){
      input.hidden=false;input.focus();input.select();return
    }
    input.hidden=true
    if(input.value===select.value)return
    input.value=select.value
    input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertReplacementText'}))
  })
  // Keep upstream Alt+Enter/keyboard and event handlers for an arbitrary tag.
  select.addEventListener('keydown',ev=>{if(ev.altKey&&ev.key==='Enter'&&!ev.isComposing){ev.preventDefault();ev.stopPropagation();input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',altKey:true,cancelable:true}))}})
}
