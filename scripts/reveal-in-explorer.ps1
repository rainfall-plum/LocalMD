# Run only for a validated, explicit owner-side reveal request. No persistent helper.
param([Parameter(Mandatory=$true)][string]$Target,[ValidateSet('folder','select')][string]$Mode='folder',[long]$RequestUtcMs=0,[switch]$ConfirmVisual)
$ErrorActionPreference='Stop'
$handedOff=$false
try {
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class LocalMDReveal {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hwnd,int cmd);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size, Tick; }
 [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
 public static uint InputTick() { var info=new LastInput{Size=8};return GetLastInputInfo(ref info)?info.Tick:0; }
 [StructLayout(LayoutKind.Sequential)] struct Rect {public int Left,Top,Right,Bottom;}
 [StructLayout(LayoutKind.Sequential)] struct Point {public int X,Y;public Point(int x,int y){X=x;Y=y;}}
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
 [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
 [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
 [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint flags);
 [DllImport("user32.dll",EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr h,int n);
 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
 const uint NoActivateOrMove=0x213; // NOACTIVATE | NOOWNERZORDER | NOMOVE | NOSIZE
 public static bool RecentIntent(uint tick,long requestMs) {
   long age=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-requestMs;
   // Reject stale requests and input during helper startup. GetLastInputInfo
   // uses the lower 32 bits of uptime and has one clock tick of granularity.
   uint idle=unchecked((uint)Environment.TickCount-tick);
   return requestMs>0 && tick!=0 && age>=0 && age<=5000 && (long)idle+16>=age;
 }
 public static bool SameGesture(IntPtr browser,uint tick) {
   return tick!=0 && GetForegroundWindow()==browser && InputTick()==tick;
 }
 public static bool PositionedAhead(IntPtr target,IntPtr browser) {
   if(!IsWindowVisible(target)||IsIconic(target))return false;
   Rect a,b;if(!GetWindowRect(target,out a)||!GetWindowRect(browser,out b))return false;
   int l=Math.Max(a.Left,b.Left),r=Math.Min(a.Right,b.Right),t=Math.Max(a.Top,b.Top),d=Math.Min(a.Bottom,b.Bottom);
   if(r-l<8||d-t<8)return false; // No overlap: do not move a window across monitors.
   IntPtr h=browser;bool above=false;
   for(int n=0;n<512;n++){h=GetWindow(h,3);if(h==IntPtr.Zero)break;if(h==target){above=true;break;}}
   if(!above)return false;
   for(int x=1;x<=3;x++)for(int y=1;y<=3;y++){
     var hit=WindowFromPoint(new Point(l+(r-l)*x/4,t+(d-t)*y/4));
     if(hit!=IntPtr.Zero&&GetAncestor(hit,2)==target)return true;
   }
   return false;
 }
 // Keep keyboard focus with the browser. Never modify a pre-existing pin.
 // Both transitions are in one synchronous finally-guarded call: no wait,
 // COM lookup, message loop or return between promotion and restoration.
 public static int ShowAboveOnce(IntPtr h,IntPtr browser,uint tick) {
   if(!SameGesture(browser,tick)||IsIconic(h)||IsHungAppWindow(h)||!IsWindowVisible(h))return 11;
   if(PositionedAhead(h,browser))return 10;
   const int GwlExStyle=-20, TopmostBit=8;
   if((GetWindowLong(h,GwlExStyle)&TopmostBit)!=0)return 11;
   Rect before,after;if(!GetWindowRect(h,out before))return 11;
   bool up=false,down=false;
   try{up=SetWindowPos(h,new IntPtr(-1),0,0,0,0,NoActivateOrMove);}
   finally{
     down=SetWindowPos(h,new IntPtr(-2),0,0,0,0,NoActivateOrMove);
     if(!down||(GetWindowLong(h,GwlExStyle)&TopmostBit)!=0)
       down=SetWindowPos(h,new IntPtr(-2),0,0,0,0,NoActivateOrMove);
   }
   if(!down||(GetWindowLong(h,GwlExStyle)&TopmostBit)!=0)return 14;
   if(!up||!GetWindowRect(h,out after)||!before.Equals(after))return 11;
   return PositionedAhead(h,browser)?10:11;
 }
 [ComImport,Guid("6d5140c1-7436-11ce-8034-00aa006009fa"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
 interface ShellServices { [PreserveSig] int QueryService(ref Guid service,ref Guid iid,out IntPtr item); }
 [ComImport,Guid("00000114-0000-0000-C000-000000000046"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
 interface OleWindow { [PreserveSig] int GetWindow(out IntPtr hwnd); [PreserveSig] int ContextSensitiveHelp(bool enter); }
 [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h,ref Point p);
 [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr h,Point p,uint flags);
 // Visible flags alone are insufficient: Windows 11 keeps background Explorer
 // tab hosts "visible" at the very same coordinates. Only use a shared HWND
 // if this specific COM view wins a local child-window hit test.
 public static bool CurrentTab(object view,IntPtr top) {
   var sid=new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
   var iid=new Guid("000214E2-0000-0000-C000-000000000046");IntPtr ptr=IntPtr.Zero;
   try{
     if(((ShellServices)view).QueryService(ref sid,ref iid,out ptr)<0||ptr==IntPtr.Zero)return false;
     var win=(OleWindow)Marshal.GetObjectForIUnknown(ptr);IntPtr tab;Rect r;
     if(win.GetWindow(out tab)<0||tab==IntPtr.Zero||tab==top||GetAncestor(tab,2)!=top||!GetWindowRect(tab,out r)||r.Right-r.Left<8||r.Bottom-r.Top<8)return false;
     for(int i=1;i<=3;i++){
       var p=new Point(r.Left+(r.Right-r.Left)*i/4,r.Top+(r.Bottom-r.Top)/2);
       if(!ScreenToClient(top,ref p)||ChildWindowFromPointEx(top,p,7)!=tab)return false;
     }
     return true;
   }catch{return false;}finally{if(ptr!=IntPtr.Zero)Marshal.Release(ptr);}
 }
 public static bool Browser(IntPtr hwnd) {
   uint pid; GetWindowThreadProcessId(hwnd,out pid);
   try{using(var p=System.Diagnostics.Process.GetProcessById((int)pid)){
     switch(p.ProcessName.ToLowerInvariant()){case "chrome":case "msedge":case "firefox":case "brave":case "vivaldi":case "opera":return true;default:return false;}
   }}catch{return false;}
 }
}
'@
    $directory=if($Mode -eq 'select'){[IO.Path]::GetDirectoryName($Target)}else{$Target}
    $first=[LocalMDReveal]::GetForegroundWindow()
    $lastInput=[LocalMDReveal]::InputTick()
    $firstIsBrowser=[LocalMDReveal]::Browser($first)
    $browser=$firstIsBrowser -and [LocalMDReveal]::RecentIntent($lastInput,$RequestUtcMs)
    $shell=New-Object -ComObject Shell.Application
    function Find-View([bool]$requireSelection) {
        $windows=@($shell.Windows())
        $candidates=@()
        foreach($w in $windows) {
            try {
                if(!$w.Visible -or $w.Document.Folder.Self.Path -ine $directory){continue}
                $h=[IntPtr][long]$w.HWND
                if($h -eq [IntPtr]::Zero){continue}
                if(@($windows | Where-Object {$_.HWND -eq $w.HWND}).Count -gt 1 -and ![LocalMDReveal]::CurrentTab($w,$h)){continue}
                if($requireSelection -and $Mode -eq 'select'){
                    $items=@($w.Document.SelectedItems() | ForEach-Object {$_.Path})
                    if($items.Count -ne 1 -or $items[0] -ine $Target){continue}
                }
                $v=[pscustomobject]@{Handle=$h;Window=$w}
                if([LocalMDReveal]::GetForegroundWindow() -eq $h){return $v}
                $candidates+=$v
            } catch {}
        }
        # For a new selection do not overwrite an arbitrary duplicate view.
        if($candidates.Count -eq 1 -or ($requireSelection -and $candidates.Count -gt 1)){return $candidates[0]}
        return $null
    }
    function Match-Target {$v=Find-View $true;if($null -ne $v){return $v.Handle};return $null}
    $hw=Match-Target
    if($null -eq $hw -and $Mode -eq 'select'){
        $parent=Find-View $false
        # Selecting the expressly requested file in an identified *background*
        # view does not present or activate it. Cursor drift in the browser is
        # not a reason to launch a duplicate Explorer for the same folder.
        $inactiveTarget=$null -ne $parent -and $parent.Handle -ne [LocalMDReveal]::GetForegroundWindow()
        $alreadyTarget=$null -ne $parent -and $parent.Handle -eq $first -and [LocalMDReveal]::RecentIntent($lastInput,$RequestUtcMs) -and [LocalMDReveal]::SameGesture($first,$lastInput)
        if($null -ne $parent -and ($inactiveTarget -or $alreadyTarget)){
            try{
                $item=$parent.Window.Document.Folder.ParseName([IO.Path]::GetFileName($Target))
                if($null -ne $item -and $item.Path -ieq $Target){
                    # SELECT | DESELECTOTHERS | ENSUREVISIBLE. No implicit focus.
                    $parent.Window.Document.SelectItem($item,13)
                    $handedOff=$true
                    $timer=[Diagnostics.Stopwatch]::StartNew()
                    do{$hw=Match-Target;if($null -ne $hw){break};Start-Sleep -Milliseconds 40}while($timer.ElapsedMilliseconds -lt 1200)
                    if($null -eq $hw){exit 12} # no duplicate after a confirmed handoff
                }
            }catch{if($handedOff){exit 12}}
        }
    }
    if($null -eq $hw){
        $exe=Join-Path $env:SystemRoot 'explorer.exe'
        $arg=if($Mode -eq 'select'){'/select,"'+$Target+'"'}else{'"'+$Target+'"'}
        $si=New-Object Diagnostics.ProcessStartInfo($exe,$arg)
        $si.UseShellExecute=$false
        # Keep Explorer itself visible; only this diagnostic-free helper is hidden.
        $proc=[Diagnostics.Process]::Start($si);$handedOff=$true;$proc.Dispose()
        $timer=[Diagnostics.Stopwatch]::StartNew()
        do {
            $hw=Match-Target
            if($null -ne $hw){break}
            Start-Sleep -Milliseconds 100
        } while($timer.ElapsedMilliseconds -lt 3200)
    }
    if($null -eq $hw){exit 12}
    # Observe existing success first, even if input changed. This path does
    # not perform activation or mutate Z order. Recheck the exact tab/selection
    # before returning -- the shell can finish a /select request asynchronously.
    function Presentation {
        if((Match-Target) -ne $hw -or [LocalMDReveal]::IsIconic($hw)){return -1}
        $fg=[LocalMDReveal]::GetForegroundWindow()
        if($fg -eq $hw){return 0}
        if($fg -eq $first -and [LocalMDReveal]::Browser($fg) -and [LocalMDReveal]::PositionedAhead($hw,$fg)){return 10}
        return -1
    }
    # Keep the original presentation/gesture policy. Only classify already
    # failed attempts. Recheck selection on the failure path before telling
    # the browser it has been located; COM views can change asynchronously.
    function Background-Reason([int]$code) {
        if((Match-Target) -ne $hw){return 19}
        return $code
    }
    function Input-Changed([int]$reason) {
        # Only this browser can attest that all intervening input in the
        # visible original page was a small pointer wobble, not another action.
        # Even if attested, show the exact view without changing keyboard focus.
        if(!$ConfirmVisual -or !$firstIsBrowser -or $reason -notin @(16,17)){return (Background-Reason $reason)}
        $age=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$RequestUtcMs
        if($age -lt 0 -or $age -gt 5000 -or [LocalMDReveal]::GetForegroundWindow() -ne $first){return (Background-Reason $reason)}
        if((Match-Target) -ne $hw){return 19}
        $tick=[LocalMDReveal]::InputTick()
        $rtt=[Diagnostics.Stopwatch]::StartNew()
        [Console]::Out.WriteLine('CHECK');[Console]::Out.Flush()
        $answer=[Console]::In.ReadLine()
        $age=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$RequestUtcMs
        if($answer -cne 'YES' -or $rtt.ElapsedMilliseconds -gt 700 -or $age -lt 0 -or $age -gt 5000){return (Background-Reason $reason)}
        if((Match-Target) -ne $hw){return 19}
        if(![LocalMDReveal]::SameGesture($first,$tick)){return (Background-Reason (Gesture-Reason $tick))}
        if([LocalMDReveal]::IsIconic($hw)){
            [void][LocalMDReveal]::ShowWindowAsync($hw,4) # SW_SHOWNOACTIVATE
            for($i=0;$i -lt 5 -and [LocalMDReveal]::IsIconic($hw);$i++){Start-Sleep -Milliseconds 20}
            if((Match-Target) -ne $hw){return 19}
            if(![LocalMDReveal]::SameGesture($first,$tick)){return (Background-Reason (Gesture-Reason $tick))}
        }
        $shown=[LocalMDReveal]::ShowAboveOnce($hw,$first,$tick)
        if($shown -eq 14){return 14}
        if($shown -ne 10){return (Background-Reason 11)}
        Start-Sleep -Milliseconds 50
        $observed=Presentation
        if($observed -ge 0){return $observed}
        return (Background-Reason 11)
    }
    function Gesture-Reason([uint32]$base=$lastInput) {
        if([LocalMDReveal]::GetForegroundWindow() -ne $first){return 18}
        if([LocalMDReveal]::InputTick() -ne $base){return 17}
        return 18
    }
    $current=Presentation;if($current -ge 0){exit $current}
    # Never interrupt a later click or switch to a different app. A Windows
    # foreground lock is respected: just one ordinary request, no forced focus.
    if(!$browser){
        $reason=if(!$firstIsBrowser){15}else{16}
        exit (Input-Changed $reason)
    }
    if(![LocalMDReveal]::SameGesture($first,$lastInput)){exit (Input-Changed (Gesture-Reason))}
    if([LocalMDReveal]::IsIconic($hw)){[void][LocalMDReveal]::ShowWindowAsync($hw,4)}
    [void][LocalMDReveal]::SetForegroundWindow($hw)
    for($i=0;$i -lt 8;$i++){
        $current=Presentation;if($current -ge 0){exit $current}
        Start-Sleep -Milliseconds 40
    }
    # The shell can reuse an HWND or change its active folder. Recheck it
    # immediately before touching Z order and before reporting success.
    if((Match-Target) -ne $hw){exit 19}
    if(![LocalMDReveal]::SameGesture($first,$lastInput)){exit (Input-Changed (Gesture-Reason))}
    $shown=[LocalMDReveal]::ShowAboveOnce($hw,$first,$lastInput)
    if($shown -ne 10){
        if($shown -eq 11){
            $reason=if(![LocalMDReveal]::SameGesture($first,$lastInput)){Gesture-Reason}else{11}
            exit (Background-Reason $reason)
        }
        exit $shown
    }
    Start-Sleep -Milliseconds 50
    if((Match-Target) -ne $hw){exit 19}
    if([LocalMDReveal]::GetForegroundWindow() -eq $hw){exit 0}
    if([LocalMDReveal]::GetForegroundWindow() -eq $first -and [LocalMDReveal]::PositionedAhead($hw,$first)){exit 10}
    $reason=if(![LocalMDReveal]::SameGesture($first,$lastInput)){Gesture-Reason}else{11}
    exit (Background-Reason $reason)
} catch { if($handedOff){exit 12};exit 13 }
