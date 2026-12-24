import type { Mode } from './api'
import { asBool, readPref, tryWritePref } from './navPrefs'

type Preferences = {searchAsYouType:boolean;searchResultMode:Mode}
const pending:Partial<Preferences> = {}
const validMode = (value:unknown) => value==='wysiwyg'||value==='ir'||value==='sv'
function failures(){
  return {automatic:pending.searchAsYouType!==undefined,resultMode:pending.searchResultMode!==undefined}
}

/** These values are browser preferences, never document state. Remember only
 * failed writes in memory so closing and reopening the popup is not a reset. */
export function readSearchPreferences(){
  return {
    automatic:pending.searchAsYouType??readPref('searchAsYouType',true,asBool),
    resultMode:pending.searchResultMode??readPref<Mode>('searchResultMode','wysiwyg',validMode),
    failed:failures()
  }
}

export function saveSearchPreference<K extends keyof Preferences>(key:K,value:Preferences[K]){
  if(tryWritePref(key,value))delete pending[key]
  else pending[key]=value
  return failures()
}
