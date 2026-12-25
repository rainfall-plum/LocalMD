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
const otherFile=path.join(folder,'乙, (复查) 02.md'),tabFolder=path.join(tmp,'tab-fixture'),tabFile=path.join(tabFolder,'other.md')
const missing=path.join(tmp,'offline'), logs=path.join(tmp,'运行 logs')
const twin=path.join(root,'其他',path.basename(folder)), twinFile=path.join(twin,path.basename(file))
const nativeHelper=await readFile(new URL('../scripts/reveal-in-explorer.ps1',import.meta.url),'utf8')
const helperType=nativeHelper.match(/Add-Type @'\r?\n([\s\S]*?)\r?\n'@/)?.[1];assert.ok(helperType)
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
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder o,int max);
 [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint cmd);
 [StructLayout(LayoutKind.Sequential)] struct Point{public int x,y;public Point(int a,int b){x=a;y=b;}}
 [StructLayout(LayoutKind.Sequential)] struct Rect{public int l,t,r,b;}
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
 [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
 [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flag);
 [DllImport("user32.dll",EntryPoint="GetWindowLongW")] static extern int GetStyle(IntPtr h,int index);
 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
 public static bool Pinned(IntPtr h){return (GetStyle(h,-20)&8)!=0;}
 public static bool PinTest(IntPtr h,bool pin){return SetWindowPos(h,new IntPtr(pin?-1:-2),0,0,0,0,0x213);}
 public static string Box(IntPtr h){Rect r;GetWindowRect(h,out r);return r.l+":"+r.t+":"+r.r+":"+r.b;}
 public static bool IsChrome(IntPtr h){var s=new StringBuilder(80);GetClassName(h,s,s.Capacity);return s.ToString()=="Chrome_WidgetWin_1";}
 public static bool Shown(IntPtr target,IntPtr browser){
    if(IsIconic(target)||browser==IntPtr.Zero||!IsChrome(browser)||GetForegroundWindow()!=browser)return false;
    var h=browser;bool above=false;for(int i=0;i<512;i++){h=GetWindow(h,3);if(h==IntPtr.Zero)break;if(h==target){above=true;break;}}
    if(!above)return false;
    Rect a,b;GetWindowRect(target,out a);GetWindowRect(browser,out b);
    var l=Math.Max(a.l,b.l);var t=Math.Max(a.t,b.t);var r=Math.Min(a.r,b.r);var d=Math.Min(a.b,b.b);
    if(r<=l||d<=t)return false;
    var hits=0;for(int i=1;i<=3;i++)for(int j=1;j<=3;j++){
     var fg=GetAncestor(WindowFromPoint(new Point(l+(r-l)*i/4,t+(d-t)*j/4)),2);if(fg==target)hits++;
    }
    return hits>=5;
 }
 // Test only, opt-in: target one disposable foreground Chrome window by title,
 // then send a four-pixel mouse move. No synthetic keyboard or activation.
 [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out Rect r);
 [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h,ref Point p);
 [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
 [DllImport("user32.dll")] static extern void mouse_event(uint flags,int dx,int dy,uint data,UIntPtr extra);
 public static bool SetTestPointer(string title,int x,int y,int w,int ht,bool step) {
   var h=GetForegroundWindow();if(!TestChrome(title)||!IsChrome(h))return false;
   Rect b;if(!GetClientRect(h,out b)||w<=0||ht<=0)return false;
   var scale=(double)(b.r-b.l)/w;
   var pt=new Point((int)Math.Round(x*scale),b.b-(int)Math.Round((ht-y)*scale));
   if(!ClientToScreen(h,ref pt)||GetAncestor(WindowFromPoint(pt),2)!=h)return false;
   if(!step)return SetCursorPos(pt.x,pt.y);
   Point current;if(!GetCursorPos(out current)||Math.Abs(current.x-pt.x)>3||Math.Abs(current.y-pt.y)>3)return false;
   var tick=LocalMDRevealInputClock();mouse_event(1,4,0,0,UIntPtr.Zero);
   System.Threading.Thread.Sleep(20);return LocalMDRevealInputClock()!=tick;
 }
 [StructLayout(LayoutKind.Sequential)] struct InputState {public int size;public uint tick;}
 [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref InputState state);
 static uint LocalMDRevealInputClock(){var r=new InputState{size=8};return GetLastInputInfo(ref r)?r.tick:0;}
 public static bool TestChrome(string title) {
   var s=new StringBuilder(512); GetWindowText(GetForegroundWindow(),s,s.Capacity);
   return s.ToString().IndexOf(title, StringComparison.Ordinal)>=0;
 }

}
'@
Add-Type @'
${helperType}
'@
$browser=[IntPtr]::Zero
$before=@($shell.Windows() | ForEach-Object {[string]$_.HWND})
[Console]::WriteLine('ready')
while($line=[Console]::ReadLine()){
  try {
    $q=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
    # If a preceding case actually received keyboard focus, let just that known
    # disposable window relinquish it. Never activate or minimize a user window.
    if($q.ambient -and $q.yieldKnown){
      $current=[WindowProbe]::GetForegroundWindow()
      foreach($v in @($shell.Windows())){try{
        $vh=[IntPtr][long]$v.HWND
        if($vh -ne $current -or $before -contains [string]$v.HWND -or $q.yieldKnown -notcontains $v.Document.Folder.Self.Path){continue}
        [void][WindowProbe]::ShowWindowAsync($vh,6);Start-Sleep -Milliseconds 100
        if([WindowProbe]::IsChrome([WindowProbe]::GetForegroundWindow())){[void][WindowProbe]::ShowWindowAsync($vh,4);Start-Sleep -Milliseconds 100}
        break
      }catch{}}
    }
    if($q.nudge){$ok=[WindowProbe]::SetTestPointer($q.nudge,[int]$q.x,[int]$q.y,[int]$q.w,[int]$q.ht,[bool]$q.step);[Console]::WriteLine([string]$ok);continue}
    if($q.capture){$browser=[WindowProbe]::GetForegroundWindow();[Console]::WriteLine('captured');continue}
    if($q.chrome){$browser=[WindowProbe]::GetForegroundWindow();if(($q.ambient -and [WindowProbe]::IsChrome($browser) -and [LocalMDReveal]::RecentIntent([LocalMDReveal]::InputTick(),[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-850)) -or (!$q.ambient -and [WindowProbe]::TestChrome($q.chrome))){[Console]::WriteLine('chrome')}else{[Console]::WriteLine('other')};continue}
    $result='not-visible-or-not-selected'; $until=[DateTime]::UtcNow.AddSeconds(6)
    do {
      $found=$false
      foreach($w in @($shell.Windows())) {
        try {
          if($before -contains [string]$w.HWND -or $w.Document.Folder.Self.Path -ne $q.dir){continue}
          $found=$true
          if($q.setupTabs){
            Add-Type -AssemblyName UIAutomationClient;Add-Type -AssemblyName UIAutomationTypes
            $win=[IntPtr][long]$w.HWND
            $old=@($shell.Windows()|Where-Object{[long]$_.HWND -eq $win.ToInt64()});if($old.Count -ne 1){throw 'fixture already contains tabs'}
            $el=[Windows.Automation.AutomationElement]::FromHandle($win)
            $cond=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::AutomationIdProperty,'AddButton')
            $add=$el.FindFirst([Windows.Automation.TreeScope]::Descendants,$cond)
            if(!$add){throw 'no fixture new tab button'}
            $add.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            $untilTab=[DateTime]::UtcNow.AddSeconds(4)
            do{Start-Sleep -Milliseconds 55;$views=@($shell.Windows()|Where-Object{[long]$_.HWND -eq $win.ToInt64()})}while($views.Count -lt 2 -and [DateTime]::UtcNow -lt $untilTab)
            $new=@($views|Where-Object{$_.Document.Folder.Self.Path -ine $q.dir})
            if($new.Count -ne 1){throw 'missing unique new test tab'}
            $new[0].Navigate2($q.tabFolder)
            do{Start-Sleep -Milliseconds 45}while($new[0].Document.Folder.Self.Path -ine $q.tabFolder -and [DateTime]::UtcNow -lt $untilTab)
            if($new[0].Document.Folder.Self.Path -ine $q.tabFolder){throw 'test tab did not navigate'}
            $cond=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::TabItem)
            $tabs=@($el.FindAll([Windows.Automation.TreeScope]::Descendants,$cond))
            $desired=@($tabs|Where-Object{$_.Current.Name -like ('*'+[IO.Path]::GetFileName($q.dir)+'*')})
            if($desired.Count -ne 1){throw 'cannot select synthetic tab by unique name'}
            $pattern=$desired[0].GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
            $pattern.Select();Start-Sleep -Milliseconds 160
            if(!$pattern.Current.IsSelected){throw 'new active-tab UI state unconfirmed'}
            $result='tabs-ready';break
          }
          if($q.tabCheck){
            Add-Type -AssemblyName UIAutomationClient;Add-Type -AssemblyName UIAutomationTypes
            $win=[IntPtr][long]$w.HWND;$el=[Windows.Automation.AutomationElement]::FromHandle($win)
            $cond=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::TabItem)
            $tabs=@($el.FindAll([Windows.Automation.TreeScope]::Descendants,$cond))
            $chosen=@($tabs|Where-Object{$_.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected})
            $result=if($chosen.Count -eq 1 -and $chosen[0].Current.Name -like ('*'+[IO.Path]::GetFileName($q.dir)+'*')){'right-tab'}else{'wrong-tab'};break
          }
          if($q.cleanup){
            $win=[IntPtr][long]$w.HWND
            $views=@($shell.Windows()|Where-Object{[long]$_.HWND -eq $win.ToInt64()})
            $prefix=[string]$q.ownedRoot+[IO.Path]::DirectorySeparatorChar
            if(@($views|Where-Object{!$_.Document.Folder.Self.Path.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)}).Count){throw 'not exclusively owned'}
            if($views.Count -gt 1){
              Add-Type -AssemblyName UIAutomationClient;Add-Type -AssemblyName UIAutomationTypes
              $el=[Windows.Automation.AutomationElement]::FromHandle($win)
              $cond=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::AutomationIdProperty,'CloseButton')
              $b=$el.FindFirst([Windows.Automation.TreeScope]::Descendants,$cond);if(!$b){throw 'missing owned tab close'}
              $b.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            }else{$w.Quit()}
            break
          }
          if(-not $w.Visible){continue}
          if($q.file){$items=@($w.Document.SelectedItems() | ForEach-Object {$_.Path});if($items.Count -ne 1 -or $items[0] -ine $q.file){continue}}
          $h=[IntPtr][long]$w.HWND
          if($q.multi){
            $fa=$w.Document.Folder.ParseName($q.first);$fb=$w.Document.Folder.ParseName($q.second)
            $w.Document.SelectItem($fa,13);$w.Document.SelectItem($fb,1)
            $result='multi='+@($w.Document.SelectedItems()).Count;break
          }
          if($q.state){$result=('{0}|{1}|{2}' -f $h,[int][WindowProbe]::Pinned($h),[WindowProbe]::Box($h));break}
          if($q.guard){
            $box=[WindowProbe]::Box($h);$pin=[WindowProbe]::Pinned($h)
            $fg=[LocalMDReveal]::GetForegroundWindow();$tick=[LocalMDReveal]::InputTick()
            $wrongFront=[LocalMDReveal]::ShowAboveOnce($h,[IntPtr]::Zero,$tick)
            $newerInput=[LocalMDReveal]::ShowAboveOnce($h,$fg,[uint32]($tick -bxor 1))
            $at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            if([LocalMDReveal]::RecentIntent($tick,$at-6000) -or [LocalMDReveal]::RecentIntent($tick,$at+1000)){throw 'expired or future intent admitted'}
            $unchanged=($box -eq [WindowProbe]::Box($h) -and $pin -eq [WindowProbe]::Pinned($h) -and $fg -eq [LocalMDReveal]::GetForegroundWindow())
            $result=("guards={0},{1},{2}" -f $wrongFront,$newerInput,[int]$unchanged);break
          }
          if($null -ne $q.pin){if(![WindowProbe]::PinTest($h,[bool]$q.pin)){throw 'pin test failed'};$result=('pin='+[int][WindowProbe]::Pinned($h));break}
          if($q.minimize){
            [void][WindowProbe]::ShowWindowAsync([IntPtr][long]$w.HWND,6)
            Start-Sleep -Milliseconds 160
            if([WindowProbe]::IsIconic([IntPtr][long]$w.HWND)){$result='minimized';break}
          } elseif([WindowProbe]::GetForegroundWindow().ToInt64() -eq [long]$w.HWND -and ![WindowProbe]::IsIconic([IntPtr][long]$w.HWND)) {
            $result='foreground';break
          } elseif([WindowProbe]::Shown($h,$browser)){$result='shown-no-activation';break} else {$result='visible-but-not-foreground'}
        } catch {}
      }
      if($q.cleanup -and -not $found){$result='closed';break}
      if($q.once -or (($q.state -or $q.multi -or $q.guard -or $q.setupTabs -or $q.tabCheck) -and $found) -or ($null -ne $q.pin -and $found) -or $result -in @('foreground','minimized','shown-no-activation')){break}
      Start-Sleep -Milliseconds 120
    } while([DateTime]::UtcNow -lt $until)
    [Console]::WriteLine($result)
  } catch {[Console]::WriteLine('observer-error')}
}`
const selectionOnly=process.env.LOCALMD_EXPLORER_SELECTION_ONLY==='1'
const ambient=selectionOnly||process.env.LOCALMD_EXPLORER_DESKTOP_PROBE==='1'
assert.ok(!ambient||!process.env.LOCALMD_EXPLORER_BASELINE,'compare old/new only via a real dedicated Chrome')
const observerScript=path.join(tmp,'observer.ps1');await writeFile(observerScript,'\uFEFF'+probe,'utf8')
const observer=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-STA','-File',observerScript],{windowsHide:true,stdio:['pipe','pipe','inherit']})
const replies=createInterface({input:observer.stdout})[Symbol.asyncIterator]()
async function reply(){const line=await replies.next();assert.ok(!line.done,'Windows shell observer stopped');return line.value.trim()}
async function observe(dir,file,cleanup=false,extra={}){
  observer.stdin.write(Buffer.from(JSON.stringify({dir,file,cleanup,ownedRoot:tmp,...extra})).toString('base64')+'\n')
  const result=await reply()
  if(cleanup)assert.equal(result,'closed','close only this test’s own Explorer windows')
  return result
}
let service,browser,legacy
try {
  assert.equal(await reply(),'ready');await mkdir(logs);await mkdir(folder,{recursive:true});await writeFile(file,'# 合成测试\r\n');await writeFile(otherFile,'# 合成乙\r\n');await mkdir(tabFolder);await writeFile(tabFile,'# tab\r\n');await mkdir(twin,{recursive:true});await writeFile(twinFile,'# twin\r\n')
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
  browser=await chromium.launch({channel:'chrome',headless:ambient})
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
    if(selectionOnly){assert.equal(await observe(null,null,false,{capture:true}),'captured');return}
    await page.evaluate(title=>{document.title=title;if(!window.qaTitleGuard){window.qaTitleGuard=new MutationObserver(()=>{if(document.title!==title)document.title=title});window.qaTitleGuard.observe(document.head,{subtree:true,childList:true,characterData:true})}},chromeTitle)
    if(!ambient)await page.bringToFront()
    const manual=process.env.LOCALMD_EXPLORER_WAIT_FOR_USER==='1'
    const until=Date.now()+(manual?5*60_000:ambient?15_000:2_000)
    for(let i=0;Date.now()<until;i++){
      if(i===12&&manual&&!humanWaitAnnounced){humanWaitAnnounced=true;console.log('WAIT (up to five minutes): select the dedicated Chrome window titled '+chromeTitle+'; no other window will be touched.')}
      if(await observe(null,null,false,{chrome:chromeTitle,ambient,yieldKnown:i===0?[root,folder,twin,logs]:[]})==='chrome'){console.log(ambient?'PRECONDITION: real ambient Chrome foreground; isolated headless Chrome drives UI (not a physical gesture)':'PRECONDITION: dedicated test Chrome is Windows foreground');return}
      await page.waitForTimeout(100)
    }
    throw Error('inconclusive: test Chrome is not the Windows foreground window before the command')
  }
  async function click(row,wobble=false){
    await checkChromeForeground()
    await row.click(wobble?{button:'right',position:{x:18,y:12}}:{button:'right'})
    let drift
    if(wobble){
      await page.evaluate(()=>{
        window.wobbleEvents=[];window.qaLastPointer=null;window.addEventListener('pointermove',e=>{window.qaLastPointer=[e.clientX,e.clientY]},{capture:true});let at;const seen=(val)=>{if(window.wobbleEvents.length<32)window.wobbleEvents.push(val)}
        window.addEventListener('click',e=>{at=[e.clientX,e.clientY];seen(['click',e.isTrusted,document.hasFocus()])},{capture:true,once:true})
        for(const name of ['pointermove','pointerover','pointerdown','wheel','keydown','scroll','blur','hashchange','pagehide'])
          window.addEventListener(name,e=>{if(at)seen(name==='pointermove'?[name,Math.round(e.clientX-at[0]),Math.round(e.clientY-at[1]),e.buttons]:[name,document.hasFocus(),e.target?.tagName||''])},{capture:name!=='blur'})
        document.documentElement.addEventListener('pointerleave',()=>{if(at)seen('left')})
      })
      const b=await menu.boundingBox(),v=await page.evaluate(()=>({w:innerWidth,ht:innerHeight}))
      drift={nudge:chromeTitle,x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2),...v}
      const target={x:drift.x,y:drift.y}
      assert.equal(await observe(null,null,false,drift),'True','native test pointer must be over the correct test Chrome')
      await page.waitForTimeout(55)
      const before=await page.evaluate(()=>window.qaLastPointer)
      if(before && Math.hypot(before[0]-target.x,before[1]-target.y)>3){
        // Per-monitor DPI and Chromium viewport emulation may have independent origins.
        // Establish the pointer in the menu using that page's measured coordinates.
        drift.x+=target.x-before[0];drift.y+=target.y-before[1]
        assert.equal(await observe(null,null,false,drift),'True','calibrated point outside test Chrome')
        await page.waitForTimeout(55)
      }
      const calibrated=await page.evaluate(()=>window.qaLastPointer)
      assert.ok(calibrated&&Math.hypot(calibrated[0]-target.x,calibrated[1]-target.y)<=5,'native pointer anchored to menu within 5 CSS px, got '+JSON.stringify([target,before,calibrated]))
    }
    const requestTrace=[]
    const trace=q=>{const u=q.url();if(!(wobble||process.env.LOCALMD_EXPLORER_ONLY_WOBBLE==='1')||q.method()!=='POST')return;try{const b=q.postDataJSON();if(u.endsWith('/api/library/files'))requestTrace.push(['begin',!!b.presentationCheck]);if(u.endsWith('/api/library/confirm-explorer'))requestTrace.push(['confirm',b.allow])}catch{}}
    page.on('request',trace)
    const final=page.waitForResponse(r=>r.url().endsWith('/api/library/confirm-explorer'),{timeout:8500}).catch(()=>null)
    const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/library/files') && r.request().method()==='POST'),(async()=>{await menu.click();if(drift){await page.waitForTimeout(110);assert.equal(await observe(null,null,false,{...drift,step:true}),'True','OS saw a real small pointer movement')}})()])
    const body=await res.json()
    if(!body.confirm){page.off('request',trace);if(wobble||process.env.LOCALMD_EXPLORER_ONLY_WOBBLE==='1')console.log('WOBBLE',JSON.stringify(requestTrace),JSON.stringify(await page.evaluate(()=>window.wobbleEvents)));return {status:res.status(),body}}
    const result=await final;page.off('request',trace);if(wobble||process.env.LOCALMD_EXPLORER_ONLY_WOBBLE==='1')console.log('WOBBLE',JSON.stringify(requestTrace),JSON.stringify(await page.evaluate(()=>window.wobbleEvents)));assert.ok(result,'one-shot visual confirmation must resolve')
    return {status:result.status(),body:await result.json(),continued:true}
  }
  async function assertShown(dir,file,receipt){
    assert.equal(receipt.status,200,JSON.stringify(receipt.body))
    assert.equal(receipt.body.opened,true);assert.equal(receipt.body.shown,true)
    assert.equal(typeof receipt.body.foreground,'boolean')
    const expected=receipt.body.foreground?'foreground':'shown-no-activation'
    assert.equal(await observe(dir,file,false,{once:true}),expected,'first observation after response, without polling')
    await page.waitForTimeout(375);assert.equal(await observe(dir,file,false,{once:true}),expected,'presentation must persist')
    console.log('Verified display:',expected)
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
  if(process.env.LOCALMD_EXPLORER_ONLY_WOBBLE==='1'&&!ambient){
    if(await rootRow.getAttribute('aria-expanded')!=='true')await rootRow.click()
    if(await childRow.getAttribute('aria-expanded')!=='true')await childRow.click()
    const a=tree.locator('[data-menu-doc]').filter({hasText:path.basename(otherFile)})
    const warm=await click(a);assert.ok(warm.body.shown||warm.body.code==='EXPLORER_BACKGROUND');console.log('WARM selected before real pointer wobble',warm.status)
    const result=await click(a,true);await assertShown(folder,otherFile,result)
    assert.equal(result.continued,true,'guarded continuation after OS pointer motion')
    console.log('PASS native post-click four-pixel wobble')
  }else if(selectionOnly){
    // Real isolated browser actions + native Shell/selection checks. A Windows
    // refusal to raise an exact match is recorded separately, never a visual pass.
    const outcomes={foreground:0,shown:0,cancelled:0};let checked=0
    async function verifySelection(dir,file,response){
      const state=await observe(dir,file,false,{state:true,once:true})
      assert.match(state,/^\d+\|[01]\|-?\d+:/,'exact match at response, with no retry window: '+state)
      if(response.status===200){
        assert.equal(response.body.opened,true);assert.equal(response.body.shown,true)
        const expected=response.body.foreground?'foreground':'shown-no-activation'
        assert.equal(await observe(dir,file,false,{once:true}),expected,'verified presentation independent of receipt')
        outcomes[response.body.foreground?'foreground':'shown']++
      }else{assert.equal(response.body.code,'EXPLORER_BACKGROUND',JSON.stringify(response));outcomes.cancelled++}
      checked++
      return state.split('|')[0]
    }
    await verifySelection(root,null,await click(rootRow));await observe(root,null,true)
    if(await rootRow.getAttribute('aria-expanded')!=='true')await rootRow.click()
    if(await childRow.getAttribute('aria-expanded')!=='true')await childRow.click()
    const a=tree.locator('[data-menu-doc]:not([title*="其他"])').filter({hasText:path.basename(file)})
    const b=tree.locator('[data-menu-doc]').filter({hasText:path.basename(otherFile)})
    const handle=await verifySelection(folder,file,await click(a))
    assert.equal(await verifySelection(folder,otherFile,await click(b)),handle)
    assert.equal(await verifySelection(folder,file,await click(a)),handle)
    assert.equal(await verifySelection(folder,file,await click(a)),handle)
    assert.equal(await observe(folder,null,false,{multi:true,first:path.basename(file),second:path.basename(otherFile)}),'multi=2')
    assert.equal(await verifySelection(folder,file,await click(a)),handle,'multiple selections reduced to exactly one')
    assert.equal(await observe(folder,null,false,{setupTabs:true,tabFolder}),'tabs-ready')
    assert.equal(await verifySelection(folder,otherFile,await click(b)),handle,'no second Explorer for active tab')
    assert.equal(await observe(folder,null,false,{tabCheck:true}),'right-tab')
    assert.equal(await verifySelection(folder,file,await click(a)),handle)
    const parentTwin=tree.locator('[data-menu-folder="qa/其他"]')
    if(await parentTwin.getAttribute('aria-expanded')!=='true')await parentTwin.click()
    const twinRow=tree.locator('[data-menu-folder="qa/其他/资料, June (示例)"]')
    if(await twinRow.getAttribute('aria-expanded')!=='true')await twinRow.click()
    const twinDoc=tree.locator('[data-menu-doc][title*="其他"]').filter({hasText:path.basename(twinFile)})
    const otherHandle=await verifySelection(twin,twinFile,await click(twinDoc));assert.notEqual(otherHandle,handle)
    assert.equal(await observe(folder,file,false,{tabCheck:true}),'right-tab')
    assert.equal(await observe(folder,null,false,{guard:true}),'guards=11,11,1')
    const offline=tree.locator('[data-menu-folder="missing"]');assert.equal((await click(offline)).status,404)
    await page.getByRole('button',{name:'设置',exact:true}).click()
    const dialog=page.getByRole('dialog');await dialog.getByRole('tab',{name:'存储与维护',exact:true}).click()
    await checkChromeForeground()
    const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/library/logs')),dialog.getByRole('button',{name:'打开日志',exact:true}).click()])
    await verifySelection(logs,null,{status:res.status(),body:await res.json()})
    console.log('SELECT-ONLY exact native target checks='+checked+'; actually observed outcomes='+JSON.stringify(outcomes))
  }else {
  await assertShown(root,null,await click(rootRow))
  assert.equal((await observe(root,null,false,{state:true})).split('|')[1],'0','new window stays ordinary')
  console.log('PASS root directory (native window)')
  await observe(root,null,true)
  if(await rootRow.getAttribute('aria-expanded')!=='true')await rootRow.click()
  await assertShown(folder,null,await click(childRow))
  const initial=await observe(folder,null,false,{state:true});assert.equal(initial.split('|')[1],'0')
  console.log('PASS nested/Unicode/comma/space directory (native window)')
  await assertShown(folder,null,await click(childRow))
  assert.equal(await observe(folder,null,false,{state:true}),initial,'existing HWND, pin and bounds unchanged')
  assert.equal(await observe(folder,null,false,{pin:true}),'pin=1')
  try{
    await assertShown(folder,null,await click(childRow))
    assert.equal((await observe(folder,null,false,{state:true})).split('|')[1],'1','never remove a pre-existing pin')
  }finally{assert.equal(await observe(folder,null,false,{pin:false}),'pin=0')}
  assert.equal(await observe(folder,null,false,{guard:true}),'guards=11,11,1','changed foreground/input token must cause immediate opt-out; bounds, pin and active window preserved')
  console.log('PASS existing normal and pre-pinned Explorer + stale gesture guards (controlled tokens)')
  assert.equal(await observe(folder,null,false,{minimize:true}),'minimized')
  await assertShown(folder,null,await click(childRow))
  assert.equal(await observe(folder,null,false,{state:true}),initial,'restoring minimized window retains bounds and pin')
  await observe(folder,null,true)
  if(await childRow.getAttribute('aria-expanded')!=='true')await childRow.click()
  const doc=tree.locator('[data-menu-doc]:not([title*="其他"])').filter({hasText:path.basename(file)})
  await assertShown(folder,file,await click(doc))
  console.log('PASS document selected in native Explorer')
  if(process.env.LOCALMD_EXPLORER_TEST_WOBBLE==='1' && !ambient){
    const result=await click(doc,true);await assertShown(folder,file,result)
    assert.equal(result.continued,true,'small movement took the guarded new continuation')
    assert.equal(result.body.foreground,false,'visual promotion never asks for keyboard focus')
    console.log('PASS native four-pixel post-click wobble; exact opened file shown, original Chrome retains keyboard focus')
  }
  const otherRow=tree.locator('[data-menu-doc]').filter({hasText:path.basename(otherFile)})
  const sameNameBefore=(await observe(folder,file,false,{state:true})).split('|')[0]
  for(const [row,target,label] of [[otherRow,otherFile,'select different file in already open parent'],[doc,file,'reselect original file'],[doc,file,'repeat same file']]){
    const response=await click(row)
    console.log('CASE',label,JSON.stringify(response))
    await assertShown(folder,target,response)
    const now=(await observe(folder,target,false,{state:true})).split('|')[0]
    assert.equal(now,sameNameBefore,'switching files should reuse exactly the same real Explorer')
    console.log('Verified same native HWND and exact single selection')
  }
  assert.equal(await observe(folder,file,false,{minimize:true}),'minimized')
  await assertShown(folder,otherFile,await click(otherRow))
  await assertShown(folder,file,await click(doc))
  console.log('PASS file from minimized window and second selection')
  assert.equal(await observe(folder,null,false,{setupTabs:true,tabFolder}),'tabs-ready')
  await assertShown(folder,otherFile,await click(otherRow))
  assert.equal((await observe(folder,otherFile,false,{state:true})).split('|')[0],sameNameBefore)
  assert.equal(await observe(folder,null,false,{tabCheck:true}),'right-tab','target is the actual user-visible tab')
  await assertShown(folder,file,await click(doc))
  console.log('PASS actual Win11 dual tabs; known visible tab selected via UI Automation; another file reused it')

  // Same visible folder/file names, different Unicode path; leave the decoy's
  // real Explorer open and check receipt/native selection against the other.
  const originalState=await observe(folder,file,false,{state:true})
  const parentTwin=tree.locator('[data-menu-folder="qa/其他"]')
  if(await parentTwin.getAttribute('aria-expanded')!=='true')await parentTwin.click()
  const twinRow=tree.locator('[data-menu-folder="qa/其他/资料, June (示例)"]')
  if(await twinRow.getAttribute('aria-expanded')!=='true')await twinRow.click()
  await assertShown(twin,null,await click(twinRow))
  assert.notEqual((await observe(twin,null,false,{state:true})).split('|')[0],originalState.split('|')[0])
  const twinDoc=tree.locator('[data-menu-doc][title*="其他"]').filter({hasText:path.basename(twinFile)})
  assert.equal(await twinDoc.count(),1,'target folder disambiguates same-name files')
  await assertShown(twin,twinFile,await click(twinDoc))
  assert.equal(await observe(folder,file,false,{state:true}),originalState,'the original same-name window is untouched')
  console.log('PASS two real same-name folders/files have distinct HWND and exactly selected file')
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
  await page.getByRole('button',{name:'设置',exact:true}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('tab',{name:'存储与维护',exact:true}).click()
  await checkChromeForeground()
  const [logsRes]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/library/logs')&&r.request().method()==='POST'),dialog.getByRole('button',{name:'打开日志',exact:true}).click()])
  await assertShown(logs,null,{status:logsRes.status(),body:await logsRes.json()})
  console.log('PASS maintenance log directory (native window)')
  }
  assert.equal(await readFile(file,'utf8'),'# 合成测试\r\n')
  assert.deepEqual(errors,[])
} finally {
  await browser?.close();await legacy?.close();await service?.close()
  try {for(const dir of [logs,twin,folder,tabFolder,root])await observe(dir,null,true)}finally{observer.stdin.end()}
  assert.equal(path.dirname(tmp),tmpdir())
  assert.ok(path.basename(tmp).startsWith('LocalMD-explorer-'))
  await rm(tmp,{recursive:true,force:true,maxRetries:3})
}
