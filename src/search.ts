import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import type { Storage } from './storage.js'
import type { Hit } from './contracts.js'

// A bounded, disposable owner-only trigram index. Recheck path, access and file
// identity before using a hit OR a negative result. Never index drafts.
export class SearchCache {
  private db = new DatabaseSync(':memory:')
  private stamps = new Map<string,{row:number;stamp:string;size:number;at:number}>()
  private bytes=0
  private serial=0
  constructor(){
    this.db.exec("CREATE VIRTUAL TABLE content USING fts5(body, tokenize='trigram')")
  }
  close(){this.db.close()}
  async text(files:Storage,id:string,query:string) {
    const old=this.stamps.get(id)
    if(old && Date.now()-old.at<60000 && await files.verifySearchSource(id,old.stamp) && this.stamps.get(id)===old){
      // Use a literal trigram candidate only for scripts with predictable folding.
      if(/^[\p{Script=Han}0-9]{3,}$/u.test(query) &&
        !this.db.prepare('SELECT 1 FROM content WHERE rowid=? AND content MATCH ?').get(old.row,'"'+query+'"'))return ''
      return String(this.db.prepare('SELECT body FROM content WHERE rowid=?').get(old.row)?.body??'')
    }
    const fresh=await files.searchRecord(id)
    if(!fresh)return
    const size=fresh.text.length*2
    if(size<=512*1024){
      const drop=(key:string)=>{
        const item=this.stamps.get(key)!
        this.db.prepare('DELETE FROM content WHERE rowid=?').run(item.row)
        this.bytes-=item.size
        this.stamps.delete(key)
      }
      if(this.stamps.has(id))drop(id)
      while(this.bytes+size>16*1024*1024 || this.stamps.size>=16000)drop(this.stamps.keys().next().value!)
      const row=++this.serial
      this.db.prepare('INSERT INTO content(rowid,body) VALUES(?,?)').run(row,fresh.text)
      this.stamps.set(id,{row,stamp:fresh.stamp,size,at:Date.now()})
      this.bytes+=size
    }
    return fresh.text
  }
}

// User expressions never run on the HTTP event loop. A slow expression can
// only hold its isolated worker until the per-document deadline.
export function regexWorker(match:RegExp){
  const worker=new Worker(`
    const {parentPort,workerData}=require('node:worker_threads')
    parentPort.on('message',({text,docId})=>{
      const hits=[]
      let line=0
      for(const value of text.split('\\n')){
        line++
        const found=workerData.exec(value.slice(0,2048))
        if(!found?.[0])continue
        hits.push({docId,line,excerpt:value.slice(Math.max(0,found.index-38),found.index+100),match:found[0].slice(0,100)})
        if(hits.length>=200)break
      }
      parentPort.postMessage(hits)
    })
  `,{eval:true,workerData:match})
  return {
    async scan(docId:string,text:string) {
      return new Promise<Hit[]>((resolve,reject)=>{
        const finish=()=>{clearTimeout(timer);worker.off('message',done);worker.off('error',error)}
        const done=(hits:Hit[])=>{finish();resolve(hits)}
        const error=(err:Error)=>{finish();reject(err)}
        const timer=setTimeout(()=>{finish();reject(Object.assign(new Error('表达式耗时过长，请简化。'),{statusCode:408}))},1200)
        worker.once('message',done).once('error',error)
        worker.postMessage({text,docId})
      })
    },
    close(){return worker.terminate()}
  }
}
