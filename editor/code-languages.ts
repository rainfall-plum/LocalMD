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
type Language={tag:string;label:string;group:string;keywords:string}
let serial=0
let dismissOpen:(()=>void)|undefined
function catalog(current:string){
  const entries:Language[]=[],known=new Set<string>()
  function add(tag:string,label:string,group:string){
    if(!known.has(tag)){
      known.add(tag)
      const key=grammarFor(tag)
      const equivalent=Object.keys(aliases).filter(x=>aliases[x]===key||x===key).join(' ')
      entries.push({tag,label,group,keywords:(tag+' '+label+' '+equivalent).toLowerCase()})
    }
  }
  add('','纯文本','')
  for(const [group,items] of groups)for(const[tag,label]of items)add(tag,label,group)
  const extra=(window as Window & {hljs?:{listLanguages:()=>string[]}}).hljs?.listLanguages()??[]
  for(const tag of [...extra].sort())add(tag,tag,'其他离线语法')
  if(current && !known.has(current)){
    // Opening the menu is never an implicit migration from an alias.
    const equivalent=entries.find(x=>x.tag===grammarFor(current.toLowerCase()))
    if(equivalent){
      equivalent.tag=current
      equivalent.keywords+=' '+current.toLowerCase()
    }else entries.splice(1,0,{tag:current,label:current,group:'',keywords:current.toLowerCase()})
  }
  return entries
}

export function languagePicker(input:HTMLInputElement,target:HTMLElement){
  const wrap=input.parentElement!
  if(wrap.querySelector('button.lmd-code-rule'))return
  input.value=[...target.querySelector(':scope > pre > code')?.classList??[]].find(x=>x.startsWith('language-'))?.slice(9)??input.value
  wrap.dataset.lmdLanguagePicker='yes'
  const trigger=document.createElement('button')
  trigger.type='button';trigger.className='lmd-code-rule';trigger.setAttribute('aria-haspopup','listbox')
  trigger.setAttribute('aria-expanded','false');trigger.setAttribute('aria-label','代码语言')
  trigger.title='选择代码语言（Alt+Enter）'
  const name=document.createElement('span');trigger.append(name)
  input.setAttribute('aria-label','手动输入代码语言');input.hidden=true
  wrap.insertBefore(trigger,input)
  const flyout=document.createElement('div');flyout.className='lmd-code-language-menu';flyout.hidden=true
  const search=document.createElement('input')
  search.type='search';search.className='lmd-code-search';search.placeholder='搜索语言…';search.autocomplete='off'
  search.setAttribute('role','combobox');search.setAttribute('aria-label','搜索代码语言')
  search.setAttribute('aria-autocomplete','list');search.setAttribute('aria-expanded','false')
  const list=document.createElement('div');list.className='lmd-code-language-list';list.id='lmd-code-languages-'+(++serial)
  list.setAttribute('role','listbox');list.setAttribute('aria-label','语言列表')
  trigger.setAttribute('aria-controls',list.id);search.setAttribute('aria-controls',list.id)
  const status=document.createElement('div');status.className='lmd-code-language-empty';status.setAttribute('role','status');status.hidden=true
  const manual=document.createElement('button');manual.type='button';manual.className='lmd-code-manual';manual.textContent='手动输入标签…'
  flyout.append(search,list,status,manual);wrap.append(flyout)
  let items:Language[]=[],rows:HTMLElement[]=[],active=-1
  let scope:AbortController|undefined
  let watch:MutationObserver|undefined
  function display(){
    const now=input.value,all=catalog('')
    const best=all.find(x=>x.tag===now)??all.find(x=>x.tag===grammarFor(now.toLowerCase()))
    name.textContent=best?.label??now
    if(now)name.title=now;else name.removeAttribute('title')
  }
  function close(restore=false){
    if(flyout.hidden)return
    flyout.hidden=true
    trigger.setAttribute('aria-expanded','false');search.setAttribute('aria-expanded','false')
    search.removeAttribute('aria-activedescendant')
    scope?.abort();scope=undefined;watch?.disconnect();watch=undefined
    if(dismissOpen===close)dismissOpen=undefined
    if(restore&&trigger.isConnected)trigger.focus({preventScroll:true})
  }
  function place(){
    const box=trigger.getBoundingClientRect()
    flyout.style.setProperty('--code-menu-room',Math.max(40,box.top-16)+'px')
  }
  function mark(i:number,scroll:boolean){
    rows[active]?.classList.remove('active')
    active=i
    if(!rows[i]){search.removeAttribute('aria-activedescendant');return}
    const row=rows[i];row.classList.add('active')
    search.setAttribute('aria-activedescendant',row.id)
    if(scroll&&row.offsetHeight){
      const a=row.getBoundingClientRect(),b=list.getBoundingClientRect()
      if(a.top<b.top)list.scrollTop-=b.top-a.top
      else if(a.bottom>b.bottom)list.scrollTop+=a.bottom-b.bottom
    }
  }
  function choose(tag:string){
    close(true);input.hidden=true
    if(tag!==input.value){
      input.value=tag
      input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertReplacementText'}))
    }
    display()
  }
  function render(){
    const query=search.value.trim().toLowerCase()
    items=catalog(input.value).filter(x=>!query||x.keywords.includes(query))
    if(query){
      const score=(x:Language)=>x.tag.toLowerCase()===query||x.label.toLowerCase()===query?0:
        x.tag.startsWith(query)||x.label.toLowerCase().startsWith(query)?1:2
      items.sort((a,b)=>score(a)-score(b))
    }
    const fragment=document.createDocumentFragment()
    let group=''
    rows=items.map((entry,index)=>{
      if(!query && entry.group && entry.group!==group){
        group=entry.group
        const heading=document.createElement('div');heading.className='lmd-code-language-group'
        heading.textContent=group;heading.setAttribute('role','presentation');fragment.append(heading)
      }
      const row=document.createElement('div')
      row.id=list.id+'-'+index;row.className='lmd-code-language-option'
      row.setAttribute('role','option');row.setAttribute('aria-selected',String(entry.tag===input.value))
      const content=document.createElement('span');content.textContent=entry.label;row.append(content)
      row.title=entry.tag||'纯文本'
      row.addEventListener('pointermove',()=>mark(index,false))
      row.addEventListener('pointerdown',ev=>ev.preventDefault())
      row.addEventListener('click',()=>choose(entry.tag))
      fragment.append(row);return row
    })
    list.replaceChildren(fragment);list.scrollTop=0
    status.hidden=items.length!==0;status.textContent=items.length?'':'没有匹配的语言'
    active=-1
    mark(query?(items.length?0:-1):items.findIndex(x=>x.tag===input.value),false)
  }
  function open(direction=0){
    if(!flyout.hidden)return
    dismissOpen?.();dismissOpen=close
    search.value='';place();flyout.hidden=false
    trigger.setAttribute('aria-expanded','true');search.setAttribute('aria-expanded','true')
    render();search.focus({preventScroll:true})
    if(direction)mark(Math.max(0,Math.min(rows.length-1,active+direction)),true)
    scope=new AbortController()
    addEventListener('resize',place,{signal:scope.signal})
    for(const type of ['pointerdown','focusin'])document.addEventListener(type,e=>{
      if(!wrap.contains(e.target as Node))close()
    },{capture:true,signal:scope.signal})
    const panel=wrap.parentElement!
    watch=new MutationObserver(()=>{if(!wrap.isConnected||panel.style.display==='none')close()})
    watch.observe(panel,{childList:true,attributes:true,attributeFilter:['style']})
  }
  trigger.addEventListener('click',()=>flyout.hidden?open():close(true))
  trigger.addEventListener('keydown',ev=>{
    if(ev.isComposing||ev.keyCode===229)return
    if(ev.altKey&&ev.key==='Enter'){
      ev.preventDefault();ev.stopPropagation();close()
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',altKey:true,cancelable:true}))
    }else if(ev.key==='ArrowDown'||ev.key==='ArrowUp'){
      ev.preventDefault();ev.stopPropagation();open(ev.key==='ArrowDown'?1:-1)
    }
  })
  search.addEventListener('input',render)
  flyout.addEventListener('keydown',ev=>{
    if(ev.isComposing||ev.keyCode===229)return
    if(ev.key==='Escape'){ev.preventDefault();ev.stopPropagation();close(true);return}
    if(ev.target!==search||ev.altKey||ev.ctrlKey||ev.metaKey)return
    if(ev.key==='ArrowDown'||ev.key==='ArrowUp'){
      ev.preventDefault()
      if(rows.length)mark(active<0?(ev.key==='ArrowDown'?0:rows.length-1):(active+(ev.key==='ArrowDown'?1:rows.length-1))%rows.length,true)
    }else if(ev.key==='Enter'){
      ev.preventDefault()
      if(items[active])choose(items[active].tag)
    }
  })
  manual.addEventListener('click',()=>{close();input.hidden=false;input.focus();input.select()})
  input.addEventListener('input',display)
  display()
}
