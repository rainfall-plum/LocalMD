export const cases=[]
const add=(id,body,text,offset,keys,expect,opts={})=>cases.push({id,body,text,offset,keys,expect,...opts})
for (const [type,marker] of [['ol','1. '],['ul','- '],['task','- [ ] '],['done','- [x] ']]) {
 const next=type==='ol'?'2. ':type==='done'?'- [ ] ':marker
 add(type+'-continue',marker+'ALPHA','ALPHA',5,['Enter','type:Beta'],marker+'ALPHA\n'+next+'Beta')
 add(type+'-split',marker+'ALPHABRAVO','ALPHABRAVO',5,['Enter'],marker+'ALPHA\n'+next+'BRAVO',{undo:true})
 add(type+'-exit',marker+'ALPHA','ALPHA',5,['Enter','Enter','type:Para'],marker+'ALPHA\n\nPara')
 add(type+'-soft',marker+'ALPHABRAVO','ALPHABRAVO',5,['Shift+Enter'],null,{soft:true})
}
add('indent','- ALPHA\n- BRAVO\n- CHARLIE','BRAVO',0,['Tab'],'- ALPHA\n  - BRAVO\n- CHARLIE',{undo:true})
add('outdent','- ALPHA\n  - BRAVO\n- CHARLIE','BRAVO',0,['Shift+Tab'],'- ALPHA\n- BRAVO\n- CHARLIE',{undo:true})
add('indent-children','- ALPHA\n- BRAVO\n  - CHILD\n    - LEAF\n- CHARLIE','BRAVO',0,['Tab'],'- ALPHA\n  - BRAVO\n    - CHILD\n      - LEAF\n- CHARLIE')
add('outdent-children','- ALPHA\n  - BRAVO\n    - CHILD\n      - LEAF\n- CHARLIE','BRAVO',0,['Shift+Tab'],'- ALPHA\n- BRAVO\n  - CHILD\n    - LEAF\n- CHARLIE')
add('nested-task','- ALPHA\n  - [x] BRAVO\n- CHARLIE','BRAVO',5,['Enter','type:Child'],'- ALPHA\n  - [x] BRAVO\n  - [ ] Child\n- CHARLIE')
add('backspace-join','- ALPHA\n- BRAVO\n- CHARLIE','BRAVO',0,['Backspace'],'- ALPHABRAVO\n- CHARLIE')
add('delete-join','- ALPHA\n- BRAVO\n- CHARLIE','ALPHA',5,['Delete'],'- ALPHABRAVO\n- CHARLIE')
add('bsp-inside','- ALPHA\n- BRAVO\n- CHARLIE','BRAVO',3,['Backspace'],'- ALPHA\n- BRVO\n- CHARLIE',{undo:true})
add('delete-inside','- ALPHA\n- BRAVO\n- CHARLIE','BRAVO',3,['Delete'],'- ALPHA\n- BRAO\n- CHARLIE')
add('selected-replace','- ALPHA\n- BRAVO\n- CHARLIE','BRAVO',1,['Shift+ArrowRight','Shift+ArrowRight','type:X'],'- ALPHA\n- BXVO\n- CHARLIE')
add('arrows','- ALPHA\n- BRAVO\n- CHARLIE','BRAVO',3,['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'],'- ALPHA\n- BRAVO\n- CHARLIE',{nav:true})
for(const [id,marker,expected] of [['ol','1. ','1. '],['ul','- ','- '],['task','- [ ] ','- [ ] '],['literal','1.','1.']]){
 add('type-'+id,'cursor','cursor',0,['Shift+End','type:'+marker+'Alpha','Enter','type:Beta'],expected+'Alpha\n'+(id==='ol'?'2. ':id==='literal'?'\n':expected)+'Beta')
}
add('type-star','cursor','cursor',0,['Shift+End','type:* Alpha','Enter','type:Beta'],'* Alpha\n* Beta')
add('type-done','cursor','cursor',0,['Shift+End','type:- [x] Alpha','Enter','type:Beta'],'- [x] Alpha\n- [ ] Beta')
add('type-zh','cursor','cursor',0,['Shift+End','type:1. ','insert:项目','Enter','insert:下一项'],'1. 项目\n2. 下一项')
add('ol-middle','1. ALPHA\n2. BRAVO\n3. CHARLIE','BRAVO',5,['Enter','type:New'],'1. ALPHA\n2. BRAVO\n3. New\n4. CHARLIE')
add('outdent-sibling-tree','- ALPHA\n  - BRAVO\n    - CHILD\n      - LEAF\n  - COUSIN\n    - OTHER\n- CHARLIE','BRAVO',3,['Shift+Tab'],'- ALPHA\n- BRAVO\n  - CHILD\n    - LEAF\n  - COUSIN\n    - OTHER\n- CHARLIE')
add('task-range-enter','- [x] ALPHABRAVO','ALPHABRAVO',5,['Shift+ArrowRight','Shift+ArrowRight','Enter'],'- [x] ALPHA\n- [ ] AVO')
add('outdent-subtree-at-start','- ALPHA\n  - BRAVO\n    - CHILD\n      - LEAF\n  - COUSIN\n    - OTHER\n- CHARLIE','BRAVO',0,['Shift+Tab'],'- ALPHA\n- BRAVO\n  - CHILD\n    - LEAF\n  - COUSIN\n    - OTHER\n- CHARLIE',{undo:true})
add('indent-mid-task','- [ ] ALPHA\n- [x] BRAVO\n- [ ] CHARLIE','BRAVO',3,['Tab','type:X'],'- [ ] ALPHA\n  - [x] BRAXVO\n- [ ] CHARLIE')
add('indent-two-items','- ALPHA\n- BRAVO\n- CHARLIE\n- DELTA','BRAVO',0,['Shift+ArrowDown','Shift+End','Tab'],'- ALPHA\n  - BRAVO\n  - CHARLIE\n- DELTA')
// Split source edits only unambiguous item headers. Do not renumber unrelated
// authored sibling numbering if non-sequential; otherwise match rendered counters.
export const sourceListCases=[
 ['indent'],['outdent'],['indent-children'],['outdent-children'],['indent-mid-task'],['outdent-sibling-tree'],
 ['ordered-indent-mid','1. ALPHA\n   1. BRXAVO\n3. CHARLIE'],
 ['ordered-outdent-mid','1. ALPHA\n2. BRXAVO\n2. CHARLIE'],
 ['mixed-outdent'],['mixed-ordered-parent','1. PARENT\n2. BRXAVO\n2. END'],
]
// SV is a literal text editor: verify the actual string, not rich list continuation.
// Its independent indentation behavior is covered by the source/code suite.
export function rawSource(c) {
 if(c.raw!==undefined)return c.raw
 if(c.id==='task-shift-home-open'||c.id==='task-shift-home-checked')return 'NewENT\n  - [ ] Sub\n- [ ] Tail'
 if(c.id==='task-home-type')return 'Z'+c.body
 if(c.id==='task-home-range')return c.body.replace('- [X] ALPHA','Z[X] ALPHA987')
 if(c.id==='task-home-nested')return c.body.replace('  - [X] BRAVO','Z  - [X] BRAVO')
 const markers={ol:'1. ',ul:'- ',task:'- [ ] ',done:'- [x] '}
 for(const [id,mark] of Object.entries(markers)){
  if(c.id===id+'-continue')return mark+'ALPHA\nBeta'
  if(c.id===id+'-exit')return mark+'ALPHA\n\nPara'
  if(c.id===id+'-split'||c.id===id+'-soft')return mark+'ALPHA\nBRAVO'
 }
 if(c.id.startsWith('type-')){
  if(c.id==='type-zh')return '1. 项目\n下一项'
  const k=c.keys.find(k=>k.startsWith('type:'));return k.slice(5)+'\nBeta'
 }
 if(c.id==='ol-middle')return '1. ALPHA\n2. BRAVO\nNew\n3. CHARLIE'
 if(c.id==='outdent-task-empty')return c.body.replace('BRAVO','BRAVO\n\nNew')
 if(c.id==='soft-tail-backspace')return c.body.replace(c.text,c.text+'X')
 if(c.id.startsWith('soft-tail-'))return c.body.replace(c.text,c.text+'\nNEWLINE')
 if(c.id==='soft-mid-key')return '- ALPHA\nNEWLINEBRAVO\n- END'
 if(c.id==='soft-mid-key-child')return c.body.replace('AChild','ACh\nNEWLINEild')
 if(c.id==='soft-mid-delete')return '- ALPHA\nRAVO\n- END'
 if(c.id==='soft-mid-undo')return '- ALPHA\nNEWLINEBRAVO\n- END'
 if(c.id==='soft-mid-title')return c.body.replace('Parent','Par\nNEWLINEent')
 if(c.id==='nested-task')return c.body.replace('BRAVO','BRAVO\nChild')
 if(c.id==='backspace-join')return c.body.replace('- BRAVO','-BRAVO')
 if(c.id==='delete-join')return c.body.replace('ALPHA\n','ALPHA')
 if(c.id==='task-range-enter')return '- [x] ALPHA\nAVO'
 return sourceListCases.find(([id])=>id===c.id)?.[1] ?? c.expect
}
add('ordered-indent-mid','1. ALPHA\n2. BRAVO\n3. CHARLIE','BRAVO',2,['Tab','type:X'],'1. ALPHA\n   1. BRXAVO\n2. CHARLIE')
add('ordered-outdent-mid','1. ALPHA\n   1. BRAVO\n2. CHARLIE','BRAVO',2,['Shift+Tab','type:X'],'1. ALPHA\n2. BRXAVO\n3. CHARLIE')
add('outdent-task-empty','- [ ] PARENT\n  - [x] BRAVO\n  - [ ] COUSIN\n    - KID\n- [ ] END','BRAVO',5,['Enter','Enter','type:New'],'- [ ] PARENT\n  - [x] BRAVO\n- [ ] New\n  - [ ] COUSIN\n    - KID\n- [ ] END')
const foldTree=['- Lead','- `lmd:toggle` Parent','  - AChild','  - `lmd:toggle` Inner','    - SECRET','  - TailChild','- Next'].join('\n')
add('fold-child-indent',foldTree,'TailChild',9,['Tab','type:X'],foldTree.replace('  - TailChild','    - TailChildX'))
add('fold-child-outdent',foldTree,'TailChild',9,['Shift+Tab','type:X'],foldTree.replace('  - TailChild','- TailChildX'))
add('mixed-outdent','- PARENT\n  1. BRAVO\n- END','BRAVO',2,['Shift+Tab','type:X'],'- PARENT\n- BRXAVO\n- END')

add('fold-closed-child-indent',foldTree,'TailChild',9,['Tab','type:X'],foldTree.replace('  - TailChild','    - TailChildX'),{close:'Inner'})
add('mixed-ordered-parent','1. PARENT\n   - BRAVO\n2. END','BRAVO',2,['Shift+Tab','type:X'],'1. PARENT\n2. BRXAVO\n3. END')
// Soft breaks at item tails should survive the next key, even before a child list.
add('soft-tail-leaf','- ALPHA\n- END','ALPHA',5,['Shift+Enter','type:NEWLINE'],'- ALPHA\n  NEWLINE\n- END')
add('soft-tail-parent','- ALPHA\n  - CHILD\n- END','ALPHA',5,['Shift+Enter','type:NEWLINE'],'- ALPHA\n  NEWLINE\n  - CHILD\n- END')
add('soft-tail-fold-body',foldTree,'AChild',6,['Shift+Enter','type:NEWLINE'],foldTree.replace('  - AChild','  - AChild\n    NEWLINE'))
add('soft-tail-fold-title',foldTree,'Parent',6,['Shift+Enter','type:NEWLINE'],foldTree.replace('Parent','Parent\n  NEWLINE'))
add('soft-tail-task','- [x] ALPHA\n- [ ] END','ALPHA',5,['Shift+Enter','type:NEWLINE'],'- [x] ALPHA\n  NEWLINE\n- [ ] END')
add('soft-tail-backspace','- ALPHA\n- END','ALPHA',5,['Shift+Enter','Backspace','type:X'],'- ALPHAX\n- END')
add('soft-tail-undo','- ALPHA\n- END','ALPHA',5,['Shift+Enter','type:NEWLINE'],'- ALPHA\n  NEWLINE\n- END',{undo:true})
add('soft-mid-key','- ALPHABRAVO\n- END','ALPHABRAVO',5,['Shift+Enter','type:NEWLINE'],'- ALPHA\n  NEWLINEBRAVO\n- END')
add('soft-mid-key-child',foldTree,'AChild',3,['Shift+Enter','type:NEWLINE'],foldTree.replace('AChild','ACh\n    NEWLINEild'))

add('soft-mid-delete','- ALPHABRAVO\n- END','ALPHABRAVO',5,['Shift+Enter','Delete'],'- ALPHA\n  RAVO\n- END')
add('soft-mid-undo','- ALPHABRAVO\n- END','ALPHABRAVO',5,['Shift+Enter','type:NEWLINE'],'- ALPHA\n  NEWLINEBRAVO\n- END',{undo:true})
add('soft-mid-title',foldTree,'Parent',3,['Shift+Enter','type:NEWLINE'],foldTree.replace('Parent','Par\n  NEWLINEent'))

// Home in a rich task must skip the native checkbox and the Markdown space.
// The source editor retains literal, physical-line Home in all three cases.
add('task-home-type','- [ ] ALPHA\n- [X] END','ALPHA',5,['Home','type:Z'],'- [ ] ZALPHA\n- [X] END')
add('task-home-range','- [X] ALPHA\n- [ ] END','ALPHA',5,['type:987','Home','Shift+ArrowRight','Shift+ArrowRight','type:Z'],'- [X] ZPHA987\n- [ ] END')
add('task-home-nested','- [ ] PARENT\n  - [X] BRAVO\n  - [ ] PEER\n- [ ] END','BRAVO',5,['Home','type:Z'],'- [ ] PARENT\n  - [X] ZBRAVO\n  - [ ] PEER\n- [ ] END')

// Shift+Home selects the task *label*, never its Markdown checkbox delimiter.
for(const mark of ['[ ]','[x]']) {
 const id=mark==='[ ]'?'task-shift-home-open':'task-shift-home-checked'
 add(id,'- '+mark+' PARENT\n  - [ ] Sub\n- [ ] Tail','PARENT',3,['Shift+Home','type:New'],'- '+mark+' NewENT\n  - [ ] Sub\n- [ ] Tail')
}
// A non-empty child continues at the same depth; the source pane remains literal.
add('nested-enter-ul','- ROOT\n  - CHILD\n- LAST','CHILD',5,['Enter','type:More'],'- ROOT\n  - CHILD\n  - More\n- LAST',{raw:'- ROOT\n  - CHILD\nMore\n- LAST'})
add('nested-enter-ol','1. ROOT\n   1. CHILDSUFFIX\n2. LAST','CHILDSUFFIX',5,['Enter','type:More'],'1. ROOT\n   1. CHILD\n   2. MoreSUFFIX\n2. LAST',{raw:'1. ROOT\n   1. CHILD\nMoreSUFFIX\n2. LAST'})
add('nested-paste-ul','- ROOT\n  - CHILDSUFFIX\n- LAST','CHILDSUFFIX',5,['paste:One\nTwo'],'- ROOT\n  - CHILDOne\n  - TwoSUFFIX\n- LAST',{raw:'- ROOT\n  - CHILDOne\nTwoSUFFIX\n- LAST'})
add('nested-paste-task','- ROOT\n  - [x] CHILDSUFFIX\n- LAST','CHILDSUFFIX',5,['paste:One\nTwo'],'- ROOT\n  - [x] CHILDOne\n  - [ ] TwoSUFFIX\n- LAST',{raw:'- ROOT\n  - [x] CHILDOne\nTwoSUFFIX\n- LAST'})
add('nested-paste-ol','1. ROOT\n   1. CHILDSUFFIX\n2. LAST','CHILDSUFFIX',5,['paste:1. One\n2. Two'],'1. ROOT\n   1. CHILDOne\n   2. TwoSUFFIX\n2. LAST',{raw:'1. ROOT\n   1. CHILD1. One\n2. TwoSUFFIX\n2. LAST'})
add('fresh-child-enter','- ROOT\n- CHILD\n- LAST','CHILD',5,['Tab','Enter','type:More'],'- ROOT\n  - CHILD\n  - More\n- LAST')
// WYS/IR normalize these optional blank lines even on ordinary typing. Assert exact persisted sibling/parent structure.
add('loose-child-enter','- ROOT\n\n  - CHILD\n\n  - PEER\n\n- LAST','CHILD',5,['Enter','type:More'],'- ROOT\n\n  - CHILD\n  - More\n  - PEER\n- LAST',{raw:'- ROOT\n\n  - CHILD\nMore\n\n  - PEER\n\n- LAST'})
add('nested-blank-paste','- ROOT\n  - CHILDSUFFIX\n- LAST','CHILDSUFFIX',5,['paste:One\n\nTwo'],'- ROOT\n  - CHILDOne\n  -\n  - TwoSUFFIX\n- LAST',{raw:'- ROOT\n  - CHILDOne\n\nTwoSUFFIX\n- LAST'})
add('nested-tail-enter','- ROOT\n  - CHILD\n    - LEAF\n- LAST','CHILD',5,['Enter','type:More'],'- ROOT\n  - CHILD\n    - LEAF\n  - More\n- LAST',{raw:'- ROOT\n  - CHILD\nMore\n    - LEAF\n- LAST'})

// A Shift+Enter continuation is not a child LI. Enter within that line must
// not create a peer marker or move following content or real child items.
for(const [kind,lead,padding,next] of [['ul','- ','  ','- '],['ol','1. ','   ','2. '],['task','- [ ] ','  ','- [ ] ']]){
 const prefix=lead+'Parent',tail='\n'+next+'Tail',fresh=['Shift+Enter','type:ABCDEF'],mid=['ArrowLeft','ArrowLeft','ArrowLeft']
 const row=(name,keys,expect,source,rest={})=>add('continuation-'+kind+'-'+name,prefix+tail,'Parent',6,keys,prefix+expect+tail,
  {raw:prefix+source+tail,...rest})
 row('enter-middle',[...fresh,...mid,'Enter','type:X'],'\n'+padding+'ABC\n'+padding+'XDEF','\nABC\nXDEF')
 row('shift-enter',[...fresh,...mid,'Shift+Enter','type:X'],'\n'+padding+'ABC\n'+padding+'XDEF','\nABC\nXDEF')
 row('delete-middle',[...fresh,...mid,'Delete'],'\n'+padding+'ABCEF','\nABCEF')
 row('backspace-middle',[...fresh,...mid,'Backspace'],'\n'+padding+'ABDEF','\nABDEF')
 row('backspace-join',[...fresh,'Home','Backspace'],'ABCDEF','ABCDEF')
 row('delete-join',[...fresh,'Home','ArrowLeft','Delete'],'ABCDEF','ABCDEF')
}
for(const [kind,head,pad,next,last] of [['ul','- ','  ','- ','- '],['ol','1. ','   ','2. ','3. ']]){
 const body=head+'Head\n'+next+'Tail',fresh=['Shift+Enter','type:ABCDEF']
 add('continuation-'+kind+'-line-start',body,'Head',4,[...fresh,'Home','Enter','type:X'],
  head+'Head\n\n'+pad+'XABCDEF\n'+next+'Tail',{raw:head+'Head\n\nXABCDEF\n'+next+'Tail'})
 add('continuation-'+kind+'-empty-exit',body,'Head',4,[...fresh,'End','Shift+Enter','Enter','type:X'],
  head+'Head\n'+pad+'ABCDEF\n'+next+'X\n'+last+'Tail',{raw:head+'Head\nABCDEF\n\nX\n'+next+'Tail'})
}
const softKeys=['Shift+Enter','type:ABCDEF','ArrowLeft','ArrowLeft','ArrowLeft']
for(const [id,body,token,offset,keys,expect,raw] of [
 ['range','- Parent\n- Tail','Parent',6,[...softKeys,'Shift+ArrowRight','Shift+ArrowRight','Enter','type:X'],'- Parent\n  ABC\n  XF\n- Tail','- Parent\nABC\nXF\n- Tail'],
 ['reverse','- Parent\n- Tail','Parent',6,[...softKeys,'Shift+ArrowLeft','Shift+ArrowLeft','Enter','type:X'],'- Parent\n  A\n  XDEF\n- Tail','- Parent\nA\nXDEF\n- Tail'],
 ['owns-child','- Parent\n  - Keep\n- Tail','Parent',6,[...softKeys,'Enter','type:X'],'- Parent\n  ABC\n  XDEF\n  - Keep\n- Tail','- Parent\nABC\nXDEF\n  - Keep\n- Tail'],
 ['deep','1. Root\n   - Parent\n     - Keep\n2. Tail','Parent',6,[...softKeys,'Enter','type:X'],'1. Root\n   - Parent\n     ABC\n     XDEF\n     - Keep\n2. Tail','1. Root\n   - Parent\nABC\nXDEF\n     - Keep\n2. Tail'],
 ['loaded','- Parent\n  ABCDEF\n- Tail','ABCDEF',3,['Enter','type:X'],'- Parent\n  ABC\n  XDEF\n- Tail','- Parent\n  ABC\nXDEF\n- Tail'],
 ['emphasis','- Parent\n  **ABCDEF**\n- Tail','ABCDEF',3,['Enter','type:X'],'- Parent\n  **ABC\n  XDEF**\n- Tail','- Parent\n  **ABC\nXDEF**\n- Tail'],
 ['after-mark','- Parent\n  **Marked** ABCDEF\n- Tail','ABCDEF',3,['Enter','type:X'],'- Parent\n  **Marked** ABC\n  XDEF\n- Tail','- Parent\n  **Marked** ABC\nXDEF\n- Tail'],
 ['tail','- Parent\n- Tail','Parent',6,['Shift+Enter','type:ABCDEF','Enter','type:X'],'- Parent\n  ABCDEF\n- X\n- Tail','- Parent\nABCDEF\nX\n- Tail']
])add('continuation-'+id,body,token,offset,keys,expect,{raw})
add('continuation-history','- Parent\n  ABCDEF\n- Tail','ABCDEF',3,['Enter'],'- Parent\n  ABC\n  DEF\n- Tail',{raw:'- Parent\n  ABC\nDEF\n- Tail',undo:true})
add('continuation-already-multiline','- Parent\n  ABCDEF\n  Other\n- Tail','ABCDEF',3,['Enter','type:X'],'- Parent\n  ABC\n  XDEF\n  Other\n- Tail',{raw:'- Parent\n  ABC\nXDEF\n  Other\n- Tail'})
// An emphasis boundary is not the end of the continuation if plain text follows.
add('continuation-end-mark','- Parent\n  ABC**DEF**GHI\n- Tail','DEF',3,['Enter','type:X'],'- Parent\n  ABC**DEF**\n  XGHI\n- Tail',{raw:'- Parent\n  ABC**DEF\nX**GHI\n- Tail'})

// Native toolbar strikethrough creates a transient STRIKE in Chromium,
// whereas an already-saved Markdown strike is typically rendered as S.
add('continuation-fresh-strike','1. GRAND\n   - HEAD\n     - DEEP\n   - SIBLING\n2. LAST','HEAD',4,
 ['Shift+Enter','type:AA BETA CC','at:BETA','Shift+ArrowRight','Shift+ArrowRight','Shift+ArrowRight','Shift+ArrowRight','tool:strike','at:BETA:2','Enter','type:X'],
 '1. GRAND\n   - HEAD\n     AA ~~BE\n     XTA~~ CC\n     - DEEP\n   - SIBLING\n2. LAST',{richOnly:true})
for(const [kind,head,pad,next,last] of [['ul','- ','  ','- ','- '],['ol','1. ','   ','2. ','3. '],['task','- [x] ','  ','- [ ] ','- [ ] ']]){
 const body=head+'HEAD\n'+next+'TAIL'
 const fresh=['Shift+Enter','type:ABC','Shift+Enter','Shift+Enter','type:DEF','ArrowLeft','ArrowLeft']
 add('continuation-'+kind+'-loose-fresh',body,'HEAD',4,[...fresh,'Enter','type:X'],
   head+'HEAD\n'+pad+'ABC\n\n'+pad+'D\n'+pad+'XEF\n'+next+'TAIL',
   {raw:head+'HEAD\nABC\n\nD\nXEF\n'+next+'TAIL'})
 add('continuation-'+kind+'-loose-loaded',head+'HEAD\n\n'+pad+'DEF\n'+next+'TAIL','DEF',1,
   ['Enter','type:X'],head+'HEAD\n\n'+pad+'D\n'+pad+'XEF\n'+next+'TAIL',
   {raw:head+'HEAD\n\n'+pad+'D\nXEF\n'+next+'TAIL'})
}
