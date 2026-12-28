// Optional, manual Windows comparison; never use the user's existing VS Code
// window or profile. Run only when LOCALMD_VSCODE_EXECUTABLE names Code.exe.
// This writes only a generated bitmap, RTF and HTML/text to the OS clipboard.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {once} from 'node:events'
import {spawn,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {chromium} from 'playwright'
import sharp from 'sharp'
const exec=promisify(execFile)
if(process.platform!=='win32'||!process.env.LOCALMD_VSCODE_EXECUTABLE)throw Error('Set LOCALMD_VSCODE_EXECUTABLE to an installed Windows Code.exe')
const code=path.resolve(process.env.LOCALMD_VSCODE_EXECUTABLE);assert.equal(path.basename(code).toLowerCase(),'code.exe');await fs.access(code)
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-vscode-clipboard-compare-')),profile=path.join(root,'profile'),extensions=path.join(root,'extensions'),work=path.join(root,'work')
let child,connection
try{
 await fs.mkdir(path.join(profile,'User'),{recursive:true});await fs.mkdir(extensions);await fs.mkdir(work)
 await fs.writeFile(path.join(profile,'User','settings.json'),JSON.stringify({'security.workspace.trust.enabled':false,'workbench.startupEditor':'none','workbench.enableExperiments':false,'extensions.autoCheckUpdates':false,'extensions.autoUpdate':false,'update.mode':'none','telemetry.telemetryLevel':'off'}))
 const f=path.join(work,'example.md'),source='SYNTHETIC TARGET\n',png=await sharp({create:{width:13,height:7,channels:3,background:'#2389d1'}}).png().toBuffer(),samplePath=path.join(root,'donor.png')
 await fs.writeFile(f,source);await fs.writeFile(samplePath,png)
 const script=path.join(root,'synthetic-clipboard.ps1'),json=path.join(root,'sample.json')
 await fs.writeFile(script,[
  'param([string]$Sample)','$ErrorActionPreference="Stop"',
  'Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing',
  '$s=Get-Content -LiteralPath $Sample -Raw -Encoding UTF8 | ConvertFrom-Json',
  '$d=New-Object System.Windows.Forms.DataObject',
  'if($s.plain){$d.SetData([System.Windows.Forms.DataFormats]::UnicodeText,$false,[string]$s.plain)}',
  'if($s.html){$d.SetData([System.Windows.Forms.DataFormats]::Html,$false,[string]$s.html)}',
  'if($s.rtf){$d.SetData([System.Windows.Forms.DataFormats]::Rtf,$false,[string]$s.rtf)}',
  '$b=[System.Drawing.Bitmap]::new([string]$s.image)',
  '$m=[System.IO.MemoryStream]::new([System.IO.File]::ReadAllBytes([string]$s.image))',
  'try{$d.SetData([System.Windows.Forms.DataFormats]::Bitmap,$true,$b);$d.SetData("PNG",$false,$m);[System.Windows.Forms.Clipboard]::SetDataObject($d,$true,5,100)}finally{$m.Dispose();$b.Dispose()}'
 ].join('\r\n'))
 const cfHtml=fragment=>{
   const start='<html><body><!--StartFragment-->',end='<!--EndFragment--></body></html>'
   const header=(a,b,c,d)=>'Version:1.0\r\nStartHTML:'+String(a).padStart(10,'0')+'\r\nEndHTML:'+String(b).padStart(10,'0')+'\r\nStartFragment:'+String(c).padStart(10,'0')+'\r\nEndFragment:'+String(d).padStart(10,'0')+'\r\n'
   const a=Buffer.byteLength(header(0,0,0,0)),c=a+Buffer.byteLength(start),d=c+Buffer.byteLength(fragment),b=d+Buffer.byteLength(end)
   return header(a,b,c,d)+start+fragment+end
 }
 const sock=net.createServer().listen(0,'127.0.0.1');await once(sock,'listening');const port=sock.address().port;await new Promise(r=>sock.close(r))
 const env={...process.env};delete env.VSCODE_IPC_HOOK_CLI;delete env.ELECTRON_RUN_AS_NODE
 child=spawn(code,['--user-data-dir',profile,'--extensions-dir',extensions,'--disable-extensions','--disable-workspace-trust','--skip-welcome','--skip-release-notes','--disable-telemetry','--new-window','--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port,f],{cwd:work,env,stdio:'ignore',windowsHide:false})
 const endpoint='http://127.0.0.1:'+port
 for(let i=0;i<100;i++){try{const r=await fetch(endpoint+'/json/version',{signal:AbortSignal.timeout(500)});if(r.ok)break}catch{}if(i===99)throw Error('Isolated Code debugger did not become available');await new Promise(r=>setTimeout(r,400))}
 connection=await chromium.connectOverCDP(endpoint)
 let page
 for(let i=0;i<80;i++){page=connection.contexts().flatMap(c=>c.pages()).find(p=>/workbench/.test(p.url()));if(page)break;await new Promise(r=>setTimeout(r,300))}
 if(!page)throw Error('Isolated VS Code workbench not found')
 page.setDefaultTimeout(15000)
 await page.getByText('example.md',{exact:true}).first().waitFor()
 const editor=page.locator('.monaco-editor .view-lines').first();await editor.waitFor()
 for(const fixture of ['plain+html+rtf+bitmap','plain+rtf+bitmap','bitmap-only']){
   const withHtml=fixture==='plain+html+rtf+bitmap',only=fixture==='bitmap-only'
   const before=(await fs.readFile(f,'utf8')),plain=only?'':withHtml?'FIRST LAST':'INDEPENDENT TEXT'
   await fs.writeFile(json,JSON.stringify({plain,html:withHtml?cfHtml('<p>FIRST <img src="file:///QA-NO-READ/missing.png" alt="A"> LAST</p>'):'',rtf:only?'':'{\\rtf1 FIRST {\\pict\\pngblip '+png.toString('hex')+'} LAST}',image:samplePath}))
   await exec('powershell.exe',['-NoProfile','-NonInteractive','-STA','-File',script,json],{windowsHide:true,timeout:15000})
   await page.bringToFront();await editor.click({position:{x:24,y:12}});await page.keyboard.press('Control+a');await page.keyboard.press('Control+v')
   await page.waitForTimeout(1600);await page.keyboard.press('Control+s')
   let result=before
   for(let i=0;i<50&&result===before;i++){await page.waitForTimeout(100);result=await fs.readFile(f,'utf8')}
   const refs=[...result.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(x=>x[1])
   const proof=[]
   for(const ref of refs){
     const image=path.resolve(work,decodeURIComponent(ref.replace(/^<|>$/g,'')))
     if(path.relative(work,image).startsWith('..'))continue
     try{const raw=await sharp(image).removeAlpha().raw().toBuffer({resolveWithObject:true});proof.push({relative:path.relative(work,image),dimensions:[raw.info.width,raw.info.height],pixel:raw.data.subarray(0,3).toString('hex')})}catch{}
   }
   console.log(JSON.stringify({fixture,text:result,changed:result!==before,markdownImageRefs:refs.length,localImageProof:proof,files:await fs.readdir(work)}))
 }
}finally{
 // Only this independently launched instance and its temporary directory.
 for(const ctx of connection?.contexts()??[])for(const p of ctx.pages())await p.close().catch(()=>{})
 await connection?.close().catch(()=>{})
 if(child&&child.exitCode===null){await Promise.race([once(child,'exit').catch(()=>{}),new Promise(r=>setTimeout(r,2500))]);if(child.exitCode===null)child.kill()}
 assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^localmd-vscode-clipboard-compare-/)
 await fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:250})
}
