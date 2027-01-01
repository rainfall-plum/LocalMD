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
const pendingManual=new WeakMap<Element,()=>void>()
/** Ctrl+S is intercepted in the sandbox before the focused field gets a keydown. */
export function commitCodeLanguageDraft(){
  const field=document.activeElement
  if(field)pendingManual.get(field)?.()
}
export function codeLanguageCatalog(current:string){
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

// Vditor replaces the property panel on navigation. Do not retain its detached
// controls/catalog for the lifetime of every previously visited code block.
const activeInputs=new WeakMap<HTMLElement,WeakRef<HTMLInputElement>>()
export function syncNativeLanguagePicker(target:HTMLElement){
  const input=activeInputs.get(target)?.deref()
  if(input?.isConnected)input.dispatchEvent(new Event('localmd:language-label'))
}
type ExternalLanguagePicker={
  choose:(tag:string)=>boolean
  restore:()=>void
  allowed:(tag:string)=>boolean
}
export function languagePicker(input:HTMLInputElement,target?:HTMLElement,external?:ExternalLanguagePicker){
  const wrap=input.parentElement!
  if(wrap.querySelector('button.lmd-code-rule'))return
  input.value=[...target?.querySelector(':scope > pre > code')?.classList??[]].find(x=>x.startsWith('language-'))?.slice(9)??input.value
  wrap.dataset.lmdLanguagePicker='yes'
  const trigger=document.createElement('button')
  trigger.type='button';trigger.className='lmd-code-rule';trigger.setAttribute('aria-haspopup','listbox')
  trigger.setAttribute('aria-expanded','false');trigger.setAttribute('aria-label',external?'更改此代码块的语言':'代码语言')
  trigger.title=external?'更改代码块语言':'选择代码语言（Alt+Enter）'
  const instance=++serial
  const name=document.createElement('span');name.id='lmd-code-language-value-'+instance
  trigger.setAttribute('aria-describedby',name.id);trigger.append(name)
  input.setAttribute('aria-label','手动输入代码语言');input.hidden=true
  // Keep the compact code-header chooser focused on known/current languages.
  // The advanced native property panel still owns its manual tag draft.
  const draft=external?undefined:document.createElement('input')
  wrap.insertBefore(trigger,input)
  if(draft){
    draft.type='text';draft.className='lmd-code-custom';draft.hidden=true
    draft.autocomplete='off';draft.spellcheck=false
    draft.setAttribute('aria-label','手动输入代码语言')
    draft.title='输入语言标签，Enter 确定，Esc 取消'
    wrap.insertBefore(draft,input)
  }
  const flyout=document.createElement('div');flyout.className='lmd-code-language-menu';flyout.hidden=true
  const search=document.createElement('input')
  search.type='search';search.className='lmd-code-search';search.placeholder='搜索语言…';search.autocomplete='off'
  search.setAttribute('role','combobox');search.setAttribute('aria-label','搜索代码语言')
  search.setAttribute('aria-autocomplete','list');search.setAttribute('aria-expanded','false')
  const list=document.createElement('div');list.className='lmd-code-language-list';list.id='lmd-code-languages-'+instance
  list.setAttribute('role','listbox');list.setAttribute('aria-label','语言列表')
  trigger.setAttribute('aria-controls',list.id);search.setAttribute('aria-controls',list.id)
  const status=document.createElement('div');status.className='lmd-code-language-empty';status.setAttribute('role','status');status.hidden=true
  const manual=external?undefined:document.createElement('button')
  flyout.append(search,list,status)
  if(manual){manual.type='button';manual.className='lmd-code-manual';manual.textContent='手动输入标签…';flyout.append(manual)}
  wrap.append(flyout)
  let items:Language[]=[],rows:HTMLElement[]=[],active=-1
  let scope:AbortController|undefined
  let watch:MutationObserver|undefined
  function display(){
    const now=input.value
    if(external){name.textContent=now||'纯文本';return}
    const all=codeLanguageCatalog('')
    const best=all.find(x=>x.tag===now)??all.find(x=>x.tag===grammarFor(now.toLowerCase()))
    name.textContent=best?.label??now
    if(now)name.title=now;else name.removeAttribute('title')
  }
  function restoreFocus(){if(external)external.restore();else if(trigger.isConnected)trigger.focus({preventScroll:true})}
  function close(restore=false){
    if(flyout.hidden)return
    flyout.hidden=true
    trigger.setAttribute('aria-expanded','false');search.setAttribute('aria-expanded','false')
    search.removeAttribute('aria-activedescendant')
    scope?.abort();scope=undefined;watch?.disconnect();watch=undefined
    if(dismissOpen===close)dismissOpen=undefined
    if(restore)restoreFocus()
  }
  function place(){
    const box=trigger.getBoundingClientRect()
    const gap=8, above=box.top-gap*2, below=innerHeight-box.bottom-gap*2
    // Wrapped controls can put the trigger near the left edge. Keep the
    // flyout in the editor viewport instead of aligning to its flex wrapper.
    // The compact in-code trigger opens directly beneath its left edge.
    // Native property panels keep their original right-aligned placement.
    const x=external?box.left:box.right-flyout.offsetWidth
    flyout.style.left=Math.max(gap,Math.min(innerWidth-gap-flyout.offsetWidth,x))+'px'
    // Leave room for search, at least one option and the manual action.
    // If neither side fits (short landscape), let the menu cover its trigger.
    const minimum=130, useBelow=above<minimum&&below>=minimum
    const bottom=above>=minimum?Math.max(gap,innerHeight-box.top+gap):gap
    flyout.style.top=useBelow?(box.bottom+gap)+'px':'auto'
    flyout.style.bottom=useBelow?'auto':bottom+'px'
    flyout.style.setProperty('--code-menu-room',Math.max(0,useBelow?below:innerHeight-bottom-gap)+'px')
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
    if(external){
      close();input.hidden=true;restoreFocus()
      if(tag!==input.value&&external.allowed(tag)&&external.choose(tag))input.value=tag
      display();return
    }
    close(true);input.hidden=true
    if(tag!==input.value){
      input.value=tag
      input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertReplacementText'}))
    }
    display()
  }
  function render(){
    const query=search.value.trim().toLowerCase()
    items=codeLanguageCatalog(input.value).filter(x=>(!external||external.allowed(x.tag))&&(!query||x.keywords.includes(query)))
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
    mark(query?(items.length?0:-1):items.findIndex(x=>x.tag===input.value),true)
  }
  function open(direction=0){
    if(!flyout.hidden)return
    dismissOpen?.();dismissOpen=close
    search.value='';flyout.hidden=false;place()
    trigger.setAttribute('aria-expanded','true');search.setAttribute('aria-expanded','true')
    render();search.focus({preventScroll:true})
    if(direction)mark(Math.max(0,Math.min(rows.length-1,active+direction)),true)
    scope=new AbortController()
    addEventListener('resize',()=>{place();mark(active,true)},{signal:scope.signal})
    for(const type of ['pointerdown','focusin'])document.addEventListener(type,e=>{
      if(!wrap.contains(e.target as Node))close()
    },{capture:true,signal:scope.signal})
    if(!external){
      const panel=wrap.parentElement!
      watch=new MutationObserver(()=>{if(!wrap.isConnected||panel.style.display==='none')close()})
      watch.observe(panel,{childList:true,attributes:true,attributeFilter:['style']})
    }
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
  if(draft&&manual){
    const finishManual=(apply:boolean,restore=false)=>{
      if(draft.hidden)return
      const tag=draft.value.trim()
      trigger.hidden=false;draft.hidden=true
      if(apply)choose(tag)
      if(restore)restoreFocus()
    }
    manual.addEventListener('click',()=>{
      close();draft.value=input.value;trigger.hidden=true;draft.hidden=false
      draft.focus({preventScroll:true});draft.select()
    })
    pendingManual.set(draft,()=>finishManual(true,true))
    draft.addEventListener('blur',()=>finishManual(true))
    draft.addEventListener('keydown',ev=>{
      if(ev.isComposing||ev.keyCode===229)return
      if(ev.key!=='Enter'&&ev.key!=='Escape')return
      ev.preventDefault();ev.stopPropagation()
      finishManual(ev.key==='Enter',true)
      if(ev.altKey&&ev.key==='Enter')input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',altKey:true,cancelable:true}))
    })
  }
  if(target)activeInputs.set(target,new WeakRef(input))
  input.addEventListener('localmd:language-label',()=>{
    if(!target||!input.isConnected)return
    input.value=[...target.querySelector(':scope > pre > code')?.classList??[]].find(x=>x.startsWith('language-'))?.slice(9)??''
    display()
  })
  input.addEventListener('input',display)
  display()
  return {
    setValue(tag:string){input.value=tag;display()},
    reset(){close();if(draft)draft.hidden=true;trigger.hidden=false},
    reposition(){if(!flyout.hidden)place()},
  }
}
