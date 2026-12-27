import {createHash} from 'node:crypto'

// Exact same half-match winner in the pinned DMP implementation, including
// the earliest equal winner for each seed and its second-seed tie rule.
// The witness only proves a lower bound; it is never returned as the winner.
// UTF-16 offsets, comparisons and recursion/deadline policy stay upstream.
export function halfMatchBounds(longtext, shorttext, i, seed) {
  const n=longtext.length, m=shorttext.length
  if(m<65536 || n-m>1024 || seed.length!==Math.floor(n/4))return null
  const lo=Math.max(0,i-32), hi=Math.min(m-seed.length,i+32)
  if(lo>hi)return null
  // Cheap rejection avoids an extra large-string scan on unrelated text.
  const head=seed.slice(0,Math.min(24,seed.length))
  if(shorttext.slice(lo,hi+head.length).indexOf(head)<0)return null
  const hit=shorttext.slice(lo,hi+seed.length).indexOf(seed)
  if(hit<0)return null
  const j=hit+lo
  // Grow one proved contiguous equal interval in bounded chunks, then
  // refine the edges in at most eighteen small comparisons. These steps
  // never call mutable instance methods or commit to a particular winner.
  const chunk=512
  let left=0,right=seed.length
  while(left+chunk<=i && left+chunk<=j &&
    longtext.slice(i-left-chunk,i-left)===shorttext.slice(j-left-chunk,j-left))left+=chunk
  while(i+right+chunk<=n && j+right+chunk<=m &&
    longtext.slice(i+right,i+right+chunk)===shorttext.slice(j+right,j+right+chunk))right+=chunk
  for(let step=chunk>>1;step>0;step>>=1){
    if(left+step<=i && left+step<=j && longtext.slice(i-left-step,i-left)===shorttext.slice(j-left-step,j-left))left+=step
    if(i+right+step<=n && j+right+step<=m && longtext.slice(i+right,i+right+step)===shorttext.slice(j+right,j+right+step))right+=step
  }
  const L=left+right
  if(L<m-2048)return null
  // min(i,k)+min(n-i,m-k) bounds the matched length at k. Outside
  // [L-(n-i), m+i-L], one of these two sums is strictly smaller than L.
  return [Math.max(0,L-(n-i)),Math.min(m-seed.length,m+i-L)]
}

const hash=s=>createHash('sha256').update(s).digest('hex')
export function patchDmpHalfMatch(version,source){
  const lf=source.replace(/\r\n/g,'\n')
  if(version!=='1.0.5'||hash(lf)!=='7cead2c7cb3e4ff5c02e173cd6b81d22005e67c47ac2ce28e4b5c73d9ffcfdb2')
    throw Error('diff-match-patch 1.0.5 source changed; review native history half-match optimization')
  const marker='    var j = -1;\n    var best_common'
  const loop='while ((j = shorttext.indexOf(seed, j + 1)) != -1) {'
  if(lf.split(marker).length!==2||lf.split(loop).length!==2)throw Error('diff-match-patch guarded site changed')
  // For a proved window trim the haystack so indexOf never scans a suffix
  // whose possible winners were already disproved. Use absolute j below.
  return lf.replace(marker,
    '    var limits = ('+halfMatchBounds.toString()+')(longtext, shorttext, i, seed);\n'+
    '    var low = limits ? limits[0] : 0;\n'+
    '    var hay = limits ? shorttext.substring(low, limits[1] + seed.length) : shorttext;\n'+
    '    var j = low - 1, relative;\n    var best_common').replace(loop,
    'while ((relative = hay.indexOf(seed, j + 1 - low)) != -1) {\n      j = low + relative;')
}
