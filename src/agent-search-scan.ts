import {Worker,parentPort,workerData} from 'node:worker_threads'

export type Section='any'|'heading'|'code'|'body'
export type ScanOptions={offset:number;limit:number;context:number;section:Section}
export type AgentHit={line:number;column:number;length:number;match:string;section:Exclude<Section,'any'>;heading?:string;before?:string;after?:string;matchTruncated?:true;detailTruncated?:true}
type Row={hit:AgentHit;offset:number;longLinesBefore?:number}
type ScanResult={rows:Row[];longLines:number}
export const AGENT_MAX_LINE_CHARS=16384
const maxLine=AGENT_MAX_LINE_CHARS
const cuts=(s:string,at:number)=>at>0&&at<s.length&&s.charCodeAt(at-1)>=0xd800&&s.charCodeAt(at-1)<=0xdbff&&s.charCodeAt(at)>=0xdc00&&s.charCodeAt(at)<=0xdfff
const slice=(s:string,start:number,end:number)=>s.slice(start+(cuts(s,start)?1:0),end-(cuts(s,end)?1:0))

// A deliberately small SOURCE classifier, not a second Markdown renderer. Only
// unindented / up to 3-space ATX headings and fenced code at the root are classified.
export function scanAgentText(text:string,pattern:RegExp,{offset,limit,context,section}:ScanOptions):ScanResult{
  const match=new RegExp(pattern.source,pattern.flags.replace(/[gy]/g,'')+'g'),rows:Row[]=[]
  let pos=0,line=0,heading='',fence='',longLines=0
  while(pos<=text.length){
    line++
    const nl=text.indexOf('\n',pos),end=nl===-1?text.length:nl
    const value=text.slice(pos,end).replace(/\r$/,'')
    const mark=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(value)
    let kind:AgentHit['section']='body'
    if(fence){
      kind='code'
      if(mark&&mark[1][0]===fence[0]&&mark[1].length>=fence.length&&!mark[2].trim())fence=''
    }else if(mark&&!(mark[1][0]==='`'&&mark[2].includes('`'))){
      fence=mark[1];kind='code'
    }else{
      const h=/^ {0,3}#{1,6}(?:[ \t]+|$)(.*)$/.exec(value)
      if(h){
        let title=h[1].trim()
        if(title.endsWith('#')){
          let i=title.length;while(i>0&&title[i-1]==='#')i--
          if(i===0||title[i-1]===' '||title[i-1]==='\t')title=title.slice(0,i).trimEnd()
        }
        heading=slice(title,0,64);kind='heading'
      }
    }
    if((section==='any'||section===kind)&&end>=offset){
      if(value.length>maxLine)longLines++
      else{
        match.lastIndex=Math.max(0,offset-pos)
        for(;;){
          const m=match.exec(value);if(!m)break
          if(!m[0]){match.lastIndex+=(value.codePointAt(match.lastIndex)??0)>0xffff?2:1;continue}
          const at=m.index,last=at+m[0].length,preview=slice(m[0],0,96)
          rows.push({offset:pos+at,...(longLines?{longLinesBefore:longLines}:{}),hit:{line,column:at+1,length:m[0].length,match:preview,section:kind,
            ...(preview.length<m[0].length?{matchTruncated:true as const}:{}),
            ...(heading&&kind!=='heading'?{heading}:{}),
            ...(context?{before:slice(value,Math.max(0,at-context),at),after:slice(value,last,last+context)}:{})}})
          if(rows.length===limit)return {rows,longLines}
        }
      }
    }
    if(nl===-1)break;pos=end+1
  }
  return {rows,longLines}
}

if(parentPort&&workerData?.kind==='localmd-agent-search'){
  const port=parentPort,pattern:RegExp=workerData.match
  port.on('message',({text,options}:{text:string;options:ScanOptions})=>port.postMessage(scanAgentText(text,pattern,options)))
}

// All user-specified patterns run off the HTTP event loop, and only one scan is
// in flight per worker. A disconnect/deadline closes the worker in its caller.
export function agentScanner(match:RegExp){
  const worker=new Worker(new URL(import.meta.url),{workerData:{kind:'localmd-agent-search',match}})
  return {
    scan(text:string,options:ScanOptions,timeout:number,signal:AbortSignal){
      return new Promise<ScanResult>((resolve,reject)=>{
        const finish=()=>{clearTimeout(timer);worker.off('message',done);worker.off('error',error);signal.removeEventListener('abort',abort)}
        const done=(result:ScanResult)=>{finish();resolve(result)}
        const error=(e:Error)=>{finish();reject(e)}
        const abort=()=>error(Object.assign(Error('查询已取消。'),{statusCode:408,code:'CANCELLED'}))
        const timer=setTimeout(()=>error(Object.assign(Error('搜索超时，请缩小范围或简化表达式。'),{statusCode:408,code:'SEARCH_TIMEOUT'})),Math.max(1,Math.min(timeout,1500)))
        worker.once('message',done).once('error',error);signal.addEventListener('abort',abort,{once:true})
        if(signal.aborted){abort();return}
        worker.postMessage({text,options})
      })
    },
    close:()=>worker.terminate()
  }
}
