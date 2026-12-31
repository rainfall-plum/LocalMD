// UI-only acceleration. Discover the source range with the real, whole-document
// model first. Never use a window's plan as permission to write to the editor.
import {buildBlockModel,blockWitnesses,sameBlockAst,type BlockModel} from './block-model'
import type {RenderAstJson,AstJsonObject} from './ast-view'
import type {Conversion,Pick} from './selection-conversion'

export type SelectionWindow={model:BlockModel;pick:Pick;offset:number;types:boolean}
const contexts=new WeakMap<BlockModel,boolean>()
function globalContext(m:BlockModel){
 let blocked=contexts.get(m)
 if(blocked===undefined){
  // A '<' or '[ref]:' inside a fenced code sample is literal. Real markup
  // and document-global definitions keep the original complete proof path.
  blocked=m.source.includes('\r\n')&&/(?<!\r)\n/.test(m.source)||m.blocks.some(b=>
   b.type!=='NodeCodeBlock'&&/\]\s*:|\[\^|<|(?:^|\n)[ \t]*\{:/u.test(m.source.slice(b.start,b.end)))
  contexts.set(m,blocked)
 }
 return blocked
}
const textBoundary=(s:string,node:AstJsonObject)=>node.Type==='NodeParagraph'&&
 /^[\p{L}][\p{L}\p{M}\p{N} ,.:;!?，。；：？！、（）()－—–-]*$/u.test(s)&&
 sameBlockAst(node.Children,[{Type:'NodeText',Data:s}])

// Speculate only between unchanged, unambiguously independent paragraph
// guards (or an actual document edge); the guards are included in every
// local candidate parse. Refuse reference definitions, footnotes, HTML/IAL,
// context-sensitive source, and nonmatching or protected parser witnesses.
export function selectionPlanningWindow(full:BlockModel,pick:Pick,render:RenderAstJson):SelectionWindow|undefined{
 const {source,blocks}=full,nodes=blockWitnesses(full)
 if(!nodes||source.length<3072||source.length>65536||blocks.length<8||blocks.length>400||
    globalContext(full))return
 const first=blocks.findIndex(b=>pick.start>=b.start&&pick.start<b.end)
 const last=blocks.findIndex(b=>pick.end>b.start&&pick.end<=b.end)
 if(first<0||last<first||last-first>5)return
 const selected=blocks.slice(first,last+1)
 if(selected.some(b=>b.protected||!['NodeParagraph','NodeList'].includes(b.type)))return
 if(/[[\]{}<>\\$]/u.test(source.slice(selected[0].start,selected.at(-1)!.end)))return
 let lo=first,hi=last
 const guard=(i:number)=>!blocks[i].protected&&textBoundary(source.slice(blocks[i].start,blocks[i].end),nodes[i])
 while(lo>0){lo--;if(guard(lo))break;if(first-lo>=4)return}
 while(hi<blocks.length-1){hi++;if(guard(hi))break;if(hi-last>=4)return}
 const offset=lo?blocks[lo].start:0,end=hi<blocks.length-1?blocks[hi].end:source.length
 if(end-offset>8192||end-offset>source.length/2)return
 const slice=source.slice(offset,end),part=buildBlockModel(slice,full.revision,render)
 if(!part.ok)return
 const m=part.model,raw=blockWitnesses(m)
 if(!raw||raw.length!==hi-lo+1||m.blocks.some((local,i)=>{
   const b=blocks[lo+i]
   return b.start!==local.start+offset||b.end!==local.end+offset||b.protected!==local.protected||
    b.movable!==local.movable||!sameBlockAst(raw[i],nodes[lo+i])
 }))return
 // Changing heading membership can retarget aliases elsewhere. Use the
 // original global planner for the type submenu whenever another heading
 // (including headings inside lists or quotes) might participate.
 const types=blocks.every((b,i)=>i>=lo&&i<=hi||
   b.type==='NodeParagraph'||b.type==='NodeCodeBlock'||b.type==='NodeTable'||b.type==='NodeThematicBreak')
 return {model:m,pick:{...pick,start:pick.start-offset,end:pick.end-offset},offset,types}
}

// Return only full-document descriptors for display; execution must still
// match the selected command and exact expected bytes against a fresh full
// plan. A window cannot authorize a direct writer or payload on its own.
export function describeWindow(full:BlockModel,w:SelectionWindow,rows:Conversion[]):Conversion[]{
 return rows.map(row=>{
  const p=row.plan,start=p.start+w.offset,end=p.end+w.offset
  return {...row,plan:{...p,baseText:full.source,start,end,
    expectedText:full.source.slice(0,start)+p.replacement+full.source.slice(end),selection:null}}
 })
}

