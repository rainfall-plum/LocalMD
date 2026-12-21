import { useEffect, useState } from 'react'
import { FullSearch } from './FullSearch'
import { LibraryHome } from './LibraryHome'
import { FileTools } from './LibraryFileActions'
import { tools, type View } from './libraryToolsEvent'
import './library.css'

export { tools } from './libraryToolsEvent'
export { FileCommands } from './LibraryFileActions'

export function LibraryTools({onNavigate}:{onNavigate:()=>void}) {
  const [view,setView]=useState<View>()
  useEffect(()=>{
    const listener=(e:Event)=>setView((e as CustomEvent<View>).detail)
    function key(e:KeyboardEvent){
      if ((e.ctrlKey||e.metaKey) && e.shiftKey && e.key.toLowerCase()==='f' && !document.querySelector('dialog[open]')) {
        e.preventDefault()
        tools({action:'search'})
      }
    }
    window.addEventListener('localmd:tools',listener)
    window.addEventListener('keydown',key)
    return ()=>{window.removeEventListener('localmd:tools',listener);window.removeEventListener('keydown',key)}
  },[])
  const done=()=>setView(undefined)
  if(!view)return null
  if(view.action==='home')return <LibraryHome done={done} openTools={action=>tools({action})}/>
  if(view.action==='search')return <FullSearch view={view} done={done} onNavigate={onNavigate}/>
  return <FileTools key={view.action} view={view} done={done}/>
}
