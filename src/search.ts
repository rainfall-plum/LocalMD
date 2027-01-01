import { DatabaseSync } from 'node:sqlite'
import { Worker, parentPort, workerData } from 'node:worker_threads'
import type { Storage } from './storage.js'
import type { Hit } from './contracts.js'

// The Agent scan reports omitted long lines, even on a no-hit page. A
// negative trigram witness alone cannot establish that reporting is complete.
function longestSourceLine(text:string){
  let longest=0
  for(let start=0;start<=text.length;){
    const nl=text.indexOf('\n',start),end=nl<0?text.length:nl
    longest=Math.max(longest,end-start-(end>start&&text.charCodeAt(end-1)===13?1:0))
    if(nl<0)break;start=end+1
  }
  return longest
}

// A bounded, disposable owner-only trigram index. Recheck path, access and file
// identity before using a hit OR a negative result. Never index drafts.
export class SearchCache {
  private db = new DatabaseSync(':memory:')
  private stamps = new Map<string,{row:number;stamp:string;size:number;at:number;longestLine?:number}>()
  private bytes=0
  private serial=0
  constructor(){
    this.db.exec("CREATE VIRTUAL TABLE content USING fts5(body, tokenize='trigram')")
  }
  close(){this.db.close()}
  async text(files:Storage,id:string,query:string,maxBytes?:number,scanLineLimit?:number) {
    const old=this.stamps.get(id)
    if(old && Date.now()-old.at<60000 && await files.verifySearchSource(id,old.stamp) && this.stamps.get(id)===old){
      // Use a literal trigram candidate only for scripts with predictable folding.
      const body=()=>String(this.db.prepare('SELECT body FROM content WHERE rowid=?').get(old.row)?.body??'')
      if((scanLineLimit===undefined||old.longestLine===undefined||old.longestLine<=scanLineLimit)&&/^[\p{Script=Han}0-9]{3,}$/u.test(query) &&
        !this.db.prepare('SELECT 1 FROM content WHERE rowid=? AND content MATCH ?').get(old.row,'"'+query+'"')){
        if(scanLineLimit===undefined||old.longestLine!==undefined)return ''
        // Calculate only for Agent negative hits that need omission accounting.
        // Ordinary owner search and the first (cold) cache fill stay unchanged.
        const text=body();old.longestLine=longestSourceLine(text)
        return old.longestLine<=scanLineLimit?'':text
      }
      return body()
    }
    const fresh=await files.searchRecord(id,maxBytes)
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

// Budgets and editor offsets are UTF-16 code units. Trim only a *split pair*
// at each edge, never normalise source text or scan/allocate the whole line.
function splitsPair(text:string, at:number):boolean {
  const prev=text.charCodeAt(at-1), next=text.charCodeAt(at)
  return prev>=0xd800 && prev<=0xdbff && next>=0xdc00 && next<=0xdfff
}
function boundedSlice(text:string, start:number, end:number):string {
  return text.slice(start+(splitsPair(text,start)?1:0),end-(splitsPair(text,end)?1:0))
}

export function searchHit(docId:string, line:number, value:string, found:RegExpExecArray):Hit {
  const start=Math.max(0,found.index-38)
  const adjusted=start+(splitsPair(value,start)?1:0)
  return {docId,line,excerpt:boundedSlice(value,start,found.index+100),
    match:boundedSlice(found[0],0,100),column:found.index,excerptOffset:found.index-adjusted}
}

// Load this module in the worker so regex and literal search use exactly the
// same excerpt rules. Do not install a handler in unrelated worker threads.
if(parentPort && workerData?.kind==='localmd-search-regex') {
  const port=parentPort, match:RegExp=workerData.match
  port.on('message',({text,docId}:{text:string;docId:string})=>{
    const hits:Hit[]=[]
    let line=0
    for(const value of text.split('\n')){
      line++
      const found=match.exec(boundedSlice(value,0,2048))
      if(!found?.[0])continue
      hits.push(searchHit(docId,line,value,found))
      if(hits.length>=200)break
    }
    port.postMessage(hits)
  })
}

// User expressions never run on the HTTP event loop. A slow expression can
// only hold its isolated worker until the per-document deadline.
export function regexWorker(match:RegExp){
  const worker=new Worker(new URL(import.meta.url),{workerData:{kind:'localmd-search-regex',match}})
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
