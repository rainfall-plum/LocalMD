import safeRegex from 'safe-regex2'
import {fail} from './leases.js'

export function searchMatcher(q:string,regex:boolean,caseSensitive:boolean,whole:boolean) {
  const pattern=regex?q:q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  let match:RegExp
  try {
    match=new RegExp(whole?'(?<![\\p{L}\\p{N}_])(?:'+pattern+')(?![\\p{L}\\p{N}_])':pattern,caseSensitive?'u':'iu')
  }catch{fail(400,'REGEX','无效的正则表达式。')}
  if(regex&&!safeRegex(q))fail(400,'REGEX','表达式过于复杂。')
  return match
}
