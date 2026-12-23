// Opt-in integration test: opens a real Windows Explorer window for disposable paths.
// Requires an interactive Windows desktop; not a mock of the process launcher.
import assert from 'node:assert/strict'
import path from 'node:path'
import net from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

assert.equal(process.platform,'win32','Windows Explorer integration requires Windows')
const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-explorer-'))
const root=path.join(tmp,'notes'), folder=path.join(root,'资料, June (示例)'), file=path.join(folder,'甲, 01.md')
const missing=path.join(tmp,'offline'), logs=path.join(tmp,'运行 logs')
// One lightweight shell observer for all cases. Match native folder and actual selection,
// never print unrelated folder names, and never dismiss a pre-existing window.
const probe=`
$ErrorActionPreference='Stop'; $shell=New-Object -ComObject Shell.Application
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class WindowProbe {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr w);
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr w, int n);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr w, StringBuilder s, int n);
 public static bool TestChrome(string title) {
   var s=new StringBuilder(512); GetWindowText(GetForegroundWindow(),s,s.Capacity);
   return s.ToString().IndexOf(title, StringComparison.Ordinal)>=0;
 }

}
'@
$before=@($shell.Windows() | ForEach-Object {[string]$_.HWND})
[Console]::WriteLine('ready')
while($line=[Console]::ReadLine()){
  try {
    $q=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
    if($q.chrome){if([WindowProbe]::TestChrome($q.chrome)){[Console]::WriteLine('chrome')}else{[Console]::WriteLine('other')};continue}
    $result='not-visible-or-not-selected'; $until=[DateTime]::UtcNow.AddSeconds(6)
    do {
      $found=$false
      foreach($w in @($shell.Windows())) {
        try {
          if($before -contains [string]$w.HWND -or $w.Document.Folder.Self.Path -ne $q.dir){continue}
          $found=$true
          if($q.cleanup){$w.Quit();continue}
          if(-not $w.Visible){continue}
          if($q.file -and @($w.Document.SelectedItems() | ForEach-Object {$_.Path}) -notcontains $q.file){continue}
          if($q.minimize){
            [void][WindowProbe]::ShowWindowAsync([IntPtr][long]$w.HWND,6)
            Start-Sleep -Milliseconds 160
            if([WindowProbe]::IsIconic([IntPtr][long]$w.HWND)){$result='minimized';break}
          } elseif([WindowProbe]::GetForegroundWindow().ToInt64() -eq [long]$w.HWND -and ![WindowProbe]::IsIconic([IntPtr][long]$w.HWND)) {
            $result='foreground';break
          } else {$result='visible-but-not-foreground'}
        } catch {}
      }
      if($q.cleanup -and -not $found){$result='closed';break}
      if($result -in @('foreground','minimized')){break}
      Start-Sleep -Milliseconds 120
    } while([DateTime]::UtcNow -lt $until)
    [Console]::WriteLine($result)
  } catch {[Console]::WriteLine('observer-error')}
}`
const observer=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(probe,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','inherit']})
const replies=createInterface({input:observer.stdout})[Symbol.asyncIterator]()
async function reply(){const line=await replies.next();assert.ok(!line.done,'Windows shell observer stopped');return line.value.trim()}
async function observe(dir,file,cleanup=false,extra={}){
  observer.stdin.write(Buffer.from(JSON.stringify({dir,file,cleanup,...extra})).toString('base64')+'\n')
  const result=await reply()
  if(cleanup)assert.equal(result,'closed','close only this test’s own Explorer windows')
  return result
}
let service,browser,legacy
try {
  assert.equal(await reply(),'ready');await mkdir(logs);await mkdir(folder,{recursive:true});await writeFile(file,'# 合成测试\r\n')
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'qa',path:root,access:'read'},{id:'missing',path:missing,access:'read'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=true;cfg.plantuml.enabled=false
  const port=net.createServer();port.listen(0,'127.0.0.1');await once(port,'listening')
  cfg.server.port=port.address().port;await new Promise(r=>port.close(r))
  service=await createServer(cfg,undefined,logs);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  const endpoint=service.origin+'/api/library/files',payload={action:'reveal',root:'qa',source:''}
  const authHeaders={'content-type':'application/json',origin:service.origin}
  const unauth=await fetch(endpoint,{method:'POST',headers:authHeaders,body:JSON.stringify(payload)})
  assert.equal(unauth.status,401)
  browser=await chromium.launch({channel:'chrome',headless:false})
  const page=await browser.newPage({viewport:{width:1340,height:840}})
  const errors=[];page.on('pageerror',e=>errors.push(e.message))
  await page.goto(service.ticket())
  await page.locator('aside > .tree-body [data-menu-folder="qa"]').waitFor()
  const session=await page.request.post(service.origin+'/api/session',{headers:{origin:service.origin},data:{ticket:''}})
  assert.equal(session.status(),200)
  const outside=await page.request.post(endpoint,{headers:{...authHeaders,'x-csrf-token':(await session.json()).csrf},data:{...payload,source:'../offline'}})
  assert.equal(outside.status(),400);assert.equal((await outside.json()).code,'NAME')
  console.log('PASS unauthorised and out-of-root reveal refused')
  const tree=page.locator('aside > .tree-body'), rootRow=tree.locator('[data-menu-folder="qa"]'), childRow=tree.locator('[data-menu-folder="qa/资料, June (示例)"]')
  const menu=page.getByRole('menuitem',{name:'在资源管理器中打开',exact:true})
  const chromeTitle='LocalMD-Reveal-QA-'+path.basename(tmp)
  let humanWaitAnnounced=false
  async function checkChromeForeground(){
    await page.evaluate(title=>{document.title=title},chromeTitle)
    await page.bringToFront()
    const manual=process.env.LOCALMD_EXPLORER_WAIT_FOR_USER==='1'
    const until=Date.now()+(manual?5*60_000:2_000)
    for(let i=0;Date.now()<until;i++){
      if(i===12&&manual&&!humanWaitAnnounced){humanWaitAnnounced=true;console.log('WAIT (up to five minutes): select the dedicated Chrome window titled '+chromeTitle+'; no other window will be touched.')}
      if(await observe(null,null,false,{chrome:chromeTitle})==='chrome'){console.log('PRECONDITION: dedicated test Chrome is Windows foreground');return}
      await page.waitForTimeout(100)
    }
    throw Error('inconclusive: test Chrome is not the Windows foreground window before the command')
  }
  async function click(row){
    await checkChromeForeground()
    await row.click({button:'right'})
    const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/library/files') && r.request().method()==='POST'),menu.click()])
    return {status:res.status(),body:await res.json()}
  }
  // Optional A/B on one visible Chrome: allow a previously built QA server
  // entrypoint, not the running profile, with its own port, state and images.
  if(process.env.LOCALMD_EXPLORER_BASELINE){
    const legacyCfg=structuredClone(cfg),s=net.createServer();s.listen(0,'127.0.0.1');await once(s,'listening')
    legacyCfg.server.port=s.address().port;await new Promise(r=>s.close(r))
    Object.assign(legacyCfg.storage,{stateDir:path.join(tmp,'legacy-state'),imageDir:path.join(tmp,'legacy-images')})
    const prior=await import(pathToFileURL(process.env.LOCALMD_EXPLORER_BASELINE).href)
    legacy=await prior.createServer(legacyCfg,undefined,logs)
    await legacy.app.listen({port:legacyCfg.server.port,host:'127.0.0.1'})
    await page.goto(legacy.ticket());await rootRow.waitFor()
    const previous=await click(rootRow);assert.equal(previous.status,200)
    console.log('BASELINE visible Chrome -> real target:',await observe(root))
    await observe(root,null,true);await legacy.close();legacy=undefined
    await page.goto(service.ticket());await rootRow.waitFor()
  }
  assert.equal((await click(rootRow)).status,200)
  assert.equal(await observe(root),'foreground','root directory should appear in Explorer')
  console.log('PASS root directory (native window)')
  await observe(root,null,true)
  if(await rootRow.getAttribute('aria-expanded')!=='true')await rootRow.click()
  assert.equal((await click(childRow)).status,200)
  assert.equal(await observe(folder),'foreground','nested directory should appear in Explorer')
  console.log('PASS nested/Unicode/comma/space directory (native window)')
  assert.equal((await click(childRow)).status,200)
  assert.equal(await observe(folder),'foreground','reused folder should be brought back to front')
  assert.equal(await observe(folder,null,false,{minimize:true}),'minimized')
  assert.equal((await click(childRow)).status,200)
  assert.equal(await observe(folder),'foreground','minimized folder should be restored and brought to front')
  await observe(folder,null,true)
  if(await childRow.getAttribute('aria-expanded')!=='true')await childRow.click()
  const doc=tree.locator('[data-menu-doc]').filter({hasText:path.basename(file)})
  assert.equal((await click(doc)).status,200)
  assert.equal(await observe(folder,file),'foreground','reveal should actually select requested file')
  console.log('PASS document selected in native Explorer')
  const systemRoot=process.env.SystemRoot
  try {
    // Fault only this Node server's child executable; the OS, browser and monitor are unaffected.
    process.env.SystemRoot=path.join(tmp,'missing-explorer')
    const unavailable=await click(rootRow)
    assert.equal(unavailable.status,503);assert.equal(unavailable.body.code,'EXPLORER_UNAVAILABLE')
    await page.getByText(unavailable.body.message,{exact:true}).first().waitFor()
    console.log('PASS launcher error is visible, not a false success')
  } finally {process.env.SystemRoot=systemRoot}
  const offline=tree.locator('[data-menu-folder="missing"]')
  const denial=await click(offline);assert.equal(denial.status,404)
  await page.getByText(denial.body.message,{exact:true}).first().waitFor();console.log('PASS unavailable directory feedback')
  await page.getByRole('button',{name:'文库',exact:true}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('button',{name:'存储与维护',exact:true}).click()
  await checkChromeForeground()
  await dialog.getByRole('button',{name:'打开日志',exact:true}).click()
  assert.equal(await observe(logs),'foreground','log directory should appear in Explorer')
  console.log('PASS maintenance log directory (native window)')
  assert.equal(await readFile(file,'utf8'),'# 合成测试\r\n')
  assert.deepEqual(errors,[])
} finally {
  await browser?.close();await legacy?.close();await service?.close()
  try {for(const dir of [logs,folder,root])await observe(dir,null,true)}finally{observer.stdin.end()}
  assert.equal(path.dirname(tmp),tmpdir())
  assert.ok(path.basename(tmp).startsWith('LocalMD-explorer-'))
  await rm(tmp,{recursive:true,force:true,maxRetries:3})
}
