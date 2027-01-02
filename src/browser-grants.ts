import {createHash,randomBytes} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {closeSync,fsyncSync,lstatSync,openSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import path from 'node:path'

export const BROWSER_GRANT_TTL = 7 * 24 * 60 * 60 * 1000
export const BROWSER_GRANT_LIMIT = 64
const MAX_FILE_BYTES = 16 * 1024
const sidPattern = /^[A-Za-z0-9_-]{43}$/
const digestPattern = /^[0-9a-f]{64}$/
const sha = (value:string) => createHash('sha256').update(value).digest('hex')

type Grant = {digest:string; expires:number}
export type GrantDisk = {read():string|undefined; write(value:string):void}
export interface BrowserGrants {
  /** Only called after a genuine, consumed launcher ticket. */
  remember(sid:string):boolean
  /** An empty-ticket request can restore an existing durable grant, never mint one. */
  restore(sid:string):boolean
  revoke(sid?:string):boolean
}

/** Storage-independent bounded trust records. Never write the bearer SID,
 * process CSRF, launch ticket, document lease or document content to this file.
 * Restoration does NOT renew the fixed seven-day launcher-issued deadline.
 * Invalid format, clock rollback, unsafe/inaccessible disk or failed atomic
 * update disables persistence for this process; genuine launcher auth still works. */
export function openBrowserGrants(disk:GrantDisk,scope:string,now=Date.now):BrowserGrants|undefined {
  if(!digestPattern.test(scope))return
  const digest=(sid:string)=>sha('LocalMD owner grant v1\0'+scope+'\0'+sid)
  let active=true
  let grants=new Map<string,Grant>()
  function replace(next:Map<string,Grant>){
    if(!active)return false
    try{
      disk.write(JSON.stringify({version:1,scope,grants:[...next.values()]}))
      grants=next
      return true
    }catch{active=false;grants.clear();return false}
  }
  function pruned(){
    const time=now()
    return new Map([...grants].filter(([,g])=>g.expires>time&&g.expires<=time+BROWSER_GRANT_TTL))
  }
  try{
    const raw=disk.read()
    if(raw!==undefined){
      // A readable owner-protected but malformed file restores NO grants.
      // Only a subsequent genuine launcher ticket may replace it with
      // a fresh record. Do not trust a partially parsed list.
      try{
        if(Buffer.byteLength(raw,'utf8')>MAX_FILE_BYTES)throw Error('Oversize grant record')
        const value:unknown=JSON.parse(raw)
        if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid grant record')
        const file=value as {version?:unknown;scope?:unknown;grants?:unknown}
        if(Object.keys(file).length!==3||file.version!==1||file.scope!==scope||!Array.isArray(file.grants)||file.grants.length>BROWSER_GRANT_LIMIT)throw Error('Invalid grant record')
        const time=now(),parsed=new Map<string,Grant>()
        for(const item of file.grants){
          if(!item||typeof item!=='object'||Object.keys(item).length!==2||
             typeof item.digest!=='string'||!digestPattern.test(item.digest)||
             !Number.isSafeInteger(item.expires)||item.expires<=0||item.expires>time+BROWSER_GRANT_TTL||
             parsed.has(item.digest))throw Error('Invalid grant record')
          parsed.set(item.digest,{digest:item.digest,expires:item.expires})
        }
        grants=parsed
      }catch{grants.clear()}
      const next=pruned()
      if(next.size!==grants.size&&!replace(next))return
    }
  }catch{return}
  return {
    remember(sid){
      if(!active||!sidPattern.test(sid))return false
      const next=pruned(),key=digest(sid)
      next.set(key,{digest:key,expires:now()+BROWSER_GRANT_TTL})
      while(next.size>BROWSER_GRANT_LIMIT){
        const oldest=[...next.values()].sort((a,b)=>a.expires-b.expires)[0]
        next.delete(oldest.digest)
      }
      return replace(next)
    },
    restore(sid){
      if(!active||!sidPattern.test(sid))return false
      const next=pruned()
      if(next.size!==grants.size&&!replace(next))return false
      return next.has(digest(sid))
    },
    revoke(sid){
      if(!active||sid!==undefined&&!sidPattern.test(sid))return false
      const next=pruned()
      if(sid===undefined)next.clear()
      else next.delete(digest(sid))
      return replace(next)
    }
  }
}

type ProtectedItem={path:string;directory:boolean}

/** The official Windows launcher already protects its LocalAppData control
 * directories. Independently verify their actual ACLs and every grant file;
 * inherited file access is fine only when every allowed principal is this
 * Windows user or SYSTEM. No path strings are interpolated into shell code. */
function assertWindowsPrivate(items:ProtectedItem[],owner:string){
  const systemRoot=process.env.SystemRoot
  if(process.platform!=='win32'||!systemRoot||!/^S-1-\d+(?:-\d+)+$/.test(owner))throw Error('Private grant store unavailable')
  const ps=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const script=[
    "$ErrorActionPreference='Stop'",
    "$items=ConvertFrom-Json -InputObject $env:LOCALMD_GRANTS_ACL_ITEMS",
    "$allowed=@($env:LOCALMD_GRANTS_ACL_OWNER,'S-1-5-18')",
    "foreach($entry in $items){",
    " if($entry.path -isnot [string]){exit 1}",
    " $attrs=[IO.File]::GetAttributes([string]$entry.path)",
    " if(([bool]($attrs -band [IO.FileAttributes]::Directory) -ne [bool]$entry.directory) -or ($attrs -band [IO.FileAttributes]::ReparsePoint)){exit 1}",
    " $sections=[Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner",
    " $acl=if($entry.directory){[IO.Directory]::GetAccessControl($entry.path,$sections)}else{[IO.File]::GetAccessControl($entry.path,$sections)}",
    " if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed){exit 1}",
    " if($entry.directory -and !$acl.AreAccessRulesProtected){exit 1}",
    " $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object {$_.AccessControlType -eq 'Allow'})",
    " if(!$rules.Count -or @($rules|Where-Object {$_.IdentityReference.Value -notin $allowed}).Count){exit 1}",
    "}",
    "exit 0"
  ].join('\n')
  execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
    windowsHide:true,timeout:8000,stdio:'ignore',
    env:{...process.env,LOCALMD_GRANTS_ACL_ITEMS:JSON.stringify(items),LOCALMD_GRANTS_ACL_OWNER:owner}
  })
}
export function windowsOwnerSid(){
  if(process.platform!=='win32'||!process.env.SystemRoot)throw Error('Windows owner unavailable')
  const result=execFileSync(path.join(process.env.SystemRoot,'System32','whoami.exe'),
    ['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true,timeout:5000})
  const owner=result.match(/S-1-\d+(?:-\d+)+/)?.[0]
  if(!owner)throw Error('Windows owner unavailable')
  return owner
}

/** Called only by the authenticated Windows service launcher, not arbitrary
 * createServer() consumers. The scope binds the Windows owner, exact profile
 * configuration and loopback origin, including document-root/storage policy.
 * The persistent file stores only scoped digests and hard expiration times. */
export function openWindowsBrowserGrants(controlDir:string,profileScope:string,now=Date.now):BrowserGrants|undefined {
  try{
    if(!path.isAbsolute(controlDir)||!profileScope)return
    const owner=windowsOwnerSid()
    const scope=sha(JSON.stringify({owner,profileScope}))
    const dir=path.resolve(controlDir),file=path.join(dir,'browser-grants-'+scope+'.json')
    const dirs:ProtectedItem[]=[{path:path.dirname(dir),directory:true},{path:dir,directory:true}]
    const present=()=>{
      try{const stat=lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_FILE_BYTES)throw Error('Invalid grant file');return stat}
      catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error}
    }
    const disk:GrantDisk={
      read(){
        const before=present()
        assertWindowsPrivate(before?[...dirs,{path:file,directory:false}]:dirs,owner)
        if(!before)return
        const value=readFileSync(file,'utf8'),after=present()
        if(!after||before.ino!==after.ino||before.dev!==after.dev||before.size!==after.size||before.mtimeMs!==after.mtimeMs||
           Buffer.byteLength(value,'utf8')>MAX_FILE_BYTES)throw Error('Grant file changed')
        return value
      },
      write(value){
        if(Buffer.byteLength(value,'utf8')>MAX_FILE_BYTES)throw Error('Grant file too large')
        assertWindowsPrivate(present()?[...dirs,{path:file,directory:false}]:dirs,owner)
        const temp=path.join(dir,'.browser-grants-'+scope+'-'+randomBytes(12).toString('hex')+'.tmp')
        let fd:number|undefined,created=false
        try{
          fd=openSync(temp,'wx');created=true
          writeFileSync(fd,value,'utf8');fsyncSync(fd);closeSync(fd);fd=undefined
          assertWindowsPrivate([...dirs,{path:temp,directory:false}],owner)
          renameSync(temp,file);created=false
          assertWindowsPrivate([...dirs,{path:file,directory:false}],owner)
        }finally{
          if(fd!==undefined)closeSync(fd)
          if(created)rmSync(temp,{force:true})
        }
      }
    }
    return openBrowserGrants(disk,scope,now)
  }catch{return}
}
