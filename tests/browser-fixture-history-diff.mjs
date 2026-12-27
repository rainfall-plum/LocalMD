// Real history UI, not a sorted list of marker names. The historical version
// is the removed/from side and the current document is the added/to side.
// Keep every authored newline and check both reconstructed versions exactly.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
const sha=s=>createHash('sha256').update(s).digest('hex')
export async function proveHistoryDiff(region,{historical,current,prefix,suffix,removed,added,approximate}){
 await region.locator('pre .removed').first().waitFor()
 const proof=await region.evaluate((el,expected)=>{
  const pre=el.querySelector('pre[aria-label="差异内容"]'),legend=el.querySelector('.legend')
  if(!pre||!legend)throw Error('history region lacks pre or legend')
  const parts=[...pre.children].map(s=>({kind:s.className,text:s.textContent}))
  const collect=kind=>parts.filter(p=>p.kind===kind).map(p=>p.text).join('')
  const old=parts.filter(p=>p.kind!=='added').map(p=>p.text).join('')
  const now=parts.filter(p=>p.kind!=='removed').map(p=>p.text).join('')
  const neutral=parts.filter(p=>!p.kind)
  const order=parts.reduce((a,p)=>{if(a.at(-1)!==p.kind)a.push(p.kind);return a},[])
  const canvas=document.createElement('canvas').getContext('2d')
  const cssColor=v=>{canvas.fillStyle='#010203';canvas.fillStyle=v.trim();return String(canvas.fillStyle)}
  const color=s=>{
   const kind=s.className,cs=getComputedStyle(s),fg=kind==='removed'?'--danger':'--success',bg=kind==='removed'?'--negative-bg':'--positive-bg'
   const actualFg=cssColor(cs.color),actualBg=cssColor(cs.backgroundColor),wantFg=cssColor(cs.getPropertyValue(fg)),wantBg=cssColor(cs.getPropertyValue(bg))
   return {kind,sign:getComputedStyle(s,'::before').content.replace(/^["']|["']$/g,''),fg:actualFg,bg:actualBg,wantFg,wantBg,exact:actualFg===wantFg&&actualBg===wantBg}
  }
  const legendProof=[...legend.querySelectorAll(':scope > span')].map(s=>({text:s.textContent,...color(s)}))
  const samples=['removed','added'].flatMap(kind=>{const nodes=[...pre.querySelectorAll('.'+kind)];return nodes.length?[color(nodes[0]),color(nodes.at(-1))]:[]})
  return {region:el.getAttribute('aria-label'),legend:legendProof,signsAndColors:samples,order,
   neutralCount:neutral.length,neutralSizes:neutral.map(p=>p.text.length),
   removedUnits:collect('removed').length,addedUnits:collect('added').length,
   removedSpans:parts.filter(p=>p.kind==='removed').length,addedSpans:parts.filter(p=>p.kind==='added').length,
   // Keep exact text equality inside the real DOM context. No trimming,
   // normalization or sorting, including the common prefix/suffix.
   exact:{historical:old===expected.historical,current:now===expected.current,removed:collect('removed')===expected.removed,added:collect('added')===expected.added,
    prefix:parts[0]?.kind===''&&parts[0].text===expected.prefix,suffix:parts.at(-1)?.kind===''&&parts.at(-1).text===expected.suffix},
   approximate:[...el.querySelectorAll('.panel-context')].some(p=>p.textContent==='差异范围较大，已按区段标示；区段内可能包含未改动的行。')
  }
 },{historical,current,prefix,suffix,removed,added})
 assert.equal(proof.region,'历史版本与当前内容的差异')
 assert.deepEqual(proof.legend.map(x=>[x.kind,x.text,x.sign]),[['removed','历史版本','−'],['added','当前内容','+']])
 const glyphs=[...proof.legend,...proof.signsAndColors]
 assert.equal(proof.signsAndColors.length,4)
 for(const p of glyphs){assert(p.exact,'actual semantic CSS paint differs: '+JSON.stringify(p));assert.equal(p.sign,p.kind==='removed'?'−':'+')}
 assert.notEqual(proof.legend[0].fg,proof.legend[1].fg,'different foreground roles')
 assert.notEqual(proof.legend[0].bg,proof.legend[1].bg,'different background roles')
 assert.deepEqual(proof.order,['','removed','added',''],'historical removals precede current additions between neutral spans')
 assert.equal(proof.neutralCount,2)
 assert.deepEqual(proof.exact,{historical:true,current:true,removed:true,added:true,prefix:true,suffix:true})
 assert.equal(proof.approximate,approximate,'coarse warning reflects actual bounded comparison')
 if(!approximate){assert.equal(proof.removedSpans,1);assert.equal(proof.addedSpans,1)}
 return {...proof,historicalSha:sha(historical),currentSha:sha(current),removedSha:sha(removed),addedSha:sha(added)}
}
