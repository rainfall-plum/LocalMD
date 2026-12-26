// Semantic controls for list-label typing; run through smart-lists.browser.mjs.
// For source mode preserve the unescaped, literally typed Markdown.
export const quoteCases=[]
function add(id,body,expect,{keys=['type:> Q'],raw=body.replace('BRAVO','> QBRAVO'),quotes=0,undo=false,scope,offset=0,text='BRAVO'}={}){
 quoteCases.push({id:'quote-'+id,body,text,offset,keys,expect,raw,quotes,undo,scope})
}
const esc='\\> QBRAVO'
for(const [kind,marker] of [['ul','- '],['ol','1. '],['task','- [ ] '],['checked','- [x] ']])
 add(kind,marker+'BRAVO',marker+esc,{scope:'li',undo:kind==='ul'})
add('nested','- Parent\n  1. BRAVO','- Parent\n  1. '+esc,{scope:'li li'})
add('loose-head','- BRAVO\n\n  child','- '+esc+'\n\n  child',{scope:'li > p'})
add('new-item','- BRAVO','- BRAVO\n- \\> Q',{keys:['Enter','type:> Q'],offset:5,raw:'- BRAVO\n> Q',scope:'li:nth-child(2)'})
add('typed-item','BRAVO','- \\> QBRAVO',{keys:['type:- > Q'],raw:'- > QBRAVO',scope:'li'})
add('mid','- Parent BRAVO','- Parent > QBRAVO',{scope:'li'})
add('heading','## BRAVO','## > QBRAVO',{scope:'h2'})
add('list-heading','- ### BRAVO','- ### > QBRAVO',{scope:'li h3'})
add('paragraph','BRAVO','> QBRAVO',{quotes:1,scope:'blockquote'})
add('continuation','- Parent\n\n  BRAVO','- Parent\n\n  > QBRAVO\n  >',{quotes:1,scope:'li > blockquote'})
add('code','```\nBRAVO\n```','```\n> QBRAVO\n```',{scope:'pre code'})
add('import-quote','- > BRAVO','- > QBRAVO\n  >',{keys:['type:Q'],raw:'- > QBRAVO',quotes:1,scope:'li > blockquote'})
add('plain-paste','BRAVO','- > Quoted\n  >\n- Tail',{keys:['Shift+End','paste:- > Quoted\n- Tail'],raw:'- > Quoted\n- Tail',quotes:1,scope:'li > blockquote'})
add('table','| Column |\n| --- |\n| BRAVO |','| Column   |\n| -------- |\n| > QBRAVO |',{scope:'td'})
add('soft-child','- Parent\n  BRAVO','- Parent\n  > QBRAVO\n  >',{quotes:1,scope:'li blockquote'})
add('chinese','- BRAVO','- \\> 说明BRAVO',{keys:['type:> ','insert:说明'],raw:'- > 说明BRAVO',scope:'li'})
add('selection','1. BRAVO','1. \\> QAVO',{keys:['Shift+ArrowRight','Shift+ArrowRight','type:> Q'],raw:'1. > QAVO',scope:'li'})
add('checkbox-start','- [x] A\n- [ ] BRAVO','- [x] A\n- [ ] '+esc,{scope:'li.vditor-task:nth-child(2)'})
add('quote-in-list','- > BRAVO','- >> QBRAVO\n  >>\n  >',{quotes:2,scope:'li > blockquote > blockquote'})
add('fold-label','- `lmd:toggle` BRAVO\n  - Child','- `lmd:toggle` > QBRAVO\n  - Child',{scope:'li li'})
add('copy-literal','- BRAVO','- '+esc,{keys:['type:> Q','Shift+ArrowLeft','Shift+ArrowLeft','Shift+ArrowLeft','copy-quote','Control+v'],scope:'li'})
add('copy-other','- BRAVO\n- Target','- '+esc+'\n- \\> QTarget',{keys:['type:> Q','Shift+ArrowLeft','Shift+ArrowLeft','Shift+ArrowLeft','copy-quote','at:Target','Control+v'],raw:'- > QBRAVO\n- > QTarget',scope:'li:nth-child(2)'})
add('explicit-paste','- BRAVO','- > QBRAVO\n  >',{keys:['paste:> Q'],raw:'- > QBRAVO',scope:'li > blockquote',quotes:1})

// Paste -> indent -> type a literal list-label '>' in the same open document.
// Check both the rendered tree and the physical Markdown after Ctrl+S.
for(const [id,pasted,escaped,raw] of [
 ['ul','- Parent\n- Target\n- Tail','- Parent\n  - \\> QTarget\n- Tail','- Parent\n  - > QTarget\n- Tail'],
 ['ol','1. Parent\n2. Target\n3. Tail','1. Parent\n   1. \\> QTarget\n2. Tail','1. Parent\n   1. > QTarget\n2. Tail'],
]){
 add('paste-indent-'+id,'BRAVO',escaped,{raw,keys:['Shift+End','paste:'+pasted,'at:Target','Tab','type:> Q'],scope:'li li'})
}
