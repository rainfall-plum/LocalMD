// Narrow source-fidelity witness for Vditor's known singleton reference
// definition projection. It removes *one* LF and moves that invisible
// definition's AST root after the neighboring paragraph. We never accept
// the reordered source: restore the original separator before exposing it.
import {readBlockNodes,sameBlockAst} from './block-model'
import type {RenderAstJson} from './ast-view'
export type ReferenceGap=Readonly<{line:string}>
const witnessed=new WeakSet<ReferenceGap>()
function uniqueLine(s:string,line:string){
 const needle=line+'\n',from=s.indexOf(needle)
 if(from<0||from>0&&s[from-1]!=='\n'||s.indexOf(needle,from+needle.length)>=0)return
 return from+needle.length
}
export function proveReferenceGap(raw:string,view:string,revision:number,render:RenderAstJson):ReferenceGap|undefined{
 // Do not pay an additional whole-document proof for large mounted notes.
 if(raw.length>32768||raw.length!==view.length+1||raw.includes('\r'))return
 let at=0;while(at<view.length&&raw[at]===view[at])at++
 if(raw[at]!=='\n'||raw[at-1]!=='\n'||raw.slice(0,at)+raw.slice(at+1)!==view)return
 const from=raw.lastIndexOf('\n',at-2)+1,line=raw.slice(from,at-1)
 // Only one simple, singleton reference definition. Never guess escaped,
 // multiline, duplicate or titled definitions or other whitespace aliases.
 if(!/^\[[^\[\]\\\r\n]+\]: [^\s<>]+$/.test(line)||uniqueLine(raw,line)!==at||uniqueLine(view,line)!==at)return
 const before=readBlockNodes(raw,revision,render),after=readBlockNodes(view,revision,render)
 if(!before||!after||before.length!==after.length)return
 const differences=before.map((node,i)=>sameBlockAst(node,after[i])?-1:i).filter(i=>i>=0)
 if(differences.length!==2||differences[1]!==differences[0]+1)return
 const i=differences[0],def=before[i],para=before[i+1]
 if(def.Type!=='NodeLinkRefDefBlock'||para.Type!=='NodeParagraph'||!Array.isArray(def.Children)||def.Children.length!==1||
    !sameBlockAst(def,after[i+1])||!sameBlockAst(para,after[i]))return
 const definition=readBlockNodes(line,revision,render)
 if(definition?.length!==1||!sameBlockAst(definition[0],def))return
 const proof=Object.freeze({line});witnessed.add(proof)
 return proof
}
// The original source, not spelling coincidence in selected text, is the
// authority. The caller separately proves the actual top-level definition
// still exists (a literal code/fence line is not a reference definition).
export function restoreReferenceGap(proof:ReferenceGap,prior:string,view:string):string|undefined{
 if(!witnessed.has(proof))return
 const old=uniqueLine(prior,proof.line),at=uniqueLine(view,proof.line)
 if(old===undefined||at===undefined||prior[old]!=='\n'||prior[old+1]==='\n')return
 if(view[at]==='\n')return view[at+1]!=='\n'?view:undefined
 if(at>=view.length)return
 return view.slice(0,at)+'\n'+view.slice(at)
}
