import { api, message, type Entry, type Mode } from './api'
import type { LibraryPrefs } from '../src/contracts'
import { readOrder, readPinned } from './treeOrder'
import { readPref, writePref } from './navPrefs'

const empty:LibraryPrefs={order:{},pinned:null,pinnedAt:0,favorites:[],tabs:[],revision:0}
const endpoint='/library/settings'

export class LibraryState {
  value = empty
  private queue=Promise.resolve()
  private generation=0
  private ready=false
  constructor(private update:()=>void, private alert:(text:string,error?:boolean)=>void) {}
  async load() {
    const gen=this.generation, pending=this.queue
    const {value}=await api<{value:LibraryPrefs|null}>(endpoint)
    if(pending!==this.queue || gen!==this.generation || (value && value.revision<this.value.revision))return
    this.ready=true
    if(!value) {
      const order=readOrder(), pinned=readPinned()
      if(Object.keys(order).length || pinned) await this.change({order,pinned})
    } else {
      this.value=value
      this.update()
    }
  }
  sync() {
    void this.queue.then(()=>this.load()).catch(e=>this.alert(message(e),true))
  }
  change(patch:Partial<Omit<LibraryPrefs,'revision'>>,notice?:string) {
    if(!this.ready){ this.alert('文库偏好尚未加载，请稍后重试。',true); this.sync(); return }
    const next={...this.value,...patch}
    this.value=next
    this.update()
    const gen=this.generation
    this.queue=this.queue.then(async()=>{
      if(gen!==this.generation)return
      const result=await api<LibraryPrefs>(endpoint,'PUT',{...next,revision:this.value.revision})
      this.value={...this.value,revision:result.revision}
      if(notice)this.alert(notice)
      this.update()
    }).catch(async e=>{
      this.generation++
      this.ready=false
      this.alert('更改未保存 · '+message(e),true)
      try { await this.load() } catch { this.alert('文库设置暂时不可用，重新连接后将重新读取。',true) }
    })
    return this.queue
  }
  toggle(id:string,key:'favorites'|'tabs'){
    const list=this.value[key]
    return this.change({[key]:list.includes(id)?list.filter(x=>x!==id):[...list,id]})
  }
}
type Resume = { active?: string; tabs:{id:string;mode:Mode}[] }
export const startup=()=>readPref<string>('startup','latest',v=>typeof v==='string'&&(['latest','resume','blank'].includes(v)||/^doc:[0-9a-f]{32}$/.test(v)))
export const resume=()=>readPref<Resume>('sessionTabs',{tabs:[]},(v:any)=>Array.isArray(v?.tabs)&&v.tabs.every((d:any)=>typeof d?.id==='string'&&['wysiwyg','ir','sv'].includes(d.mode)))
export function remember(tabs:{file:Entry;mode:Mode}[],active?:string) {
  if(startup()==='resume')writePref('sessionTabs',{active,tabs:tabs.map(d=>({id:d.file.docId,mode:d.mode}))})
}
