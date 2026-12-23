# Run only for a validated, explicit owner-side reveal request. No persistent helper.
param([Parameter(Mandatory=$true)][string]$Target,[ValidateSet('folder','select')][string]$Mode='folder',[long]$RequestUtcMs=0)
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
    $browser=[LocalMDReveal]::Browser($first) -and [LocalMDReveal]::RecentIntent($lastInput,$RequestUtcMs)
    $shell=New-Object -ComObject Shell.Application
    function Match-Target {
        $windows=@($shell.Windows())
        $best=$null
        foreach($w in $windows) {
            try {
                if(!$w.Visible -or $w.Document.Folder.Self.Path -ine $directory){continue}
                if($Mode -eq 'select' -and @($w.Document.SelectedItems() | ForEach-Object {$_.Path}) -notcontains $Target){continue}
                $h=[IntPtr][long]$w.HWND
                if($h -eq [IntPtr]::Zero){continue}
                # Other tabs can share the same top-level HWND. Do not activate
                # an ambiguous match by guessing which tab is on screen.
                if(@($windows | Where-Object {$_.HWND -eq $w.HWND}).Count -ne 1){continue}
                if([LocalMDReveal]::GetForegroundWindow() -eq $h){return $h}
                if($null -eq $best){$best=$h}
            } catch {}
        }
        return $best
    }
    $hw=Match-Target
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
    if([LocalMDReveal]::GetForegroundWindow() -eq $hw -and ![LocalMDReveal]::IsIconic($hw)){exit 0}
    # Never interrupt a later click or switch to a different app. A Windows
    # foreground lock is respected: just one ordinary request, no forced focus.
    if(!$browser -or ![LocalMDReveal]::SameGesture($first,$lastInput)){exit 11}
    if([LocalMDReveal]::IsIconic($hw)){[void][LocalMDReveal]::ShowWindowAsync($hw,4)}
    [void][LocalMDReveal]::SetForegroundWindow($hw)
    for($i=0;$i -lt 8;$i++){
        if([LocalMDReveal]::GetForegroundWindow() -eq $hw -and ![LocalMDReveal]::IsIconic($hw)){exit 0}
        Start-Sleep -Milliseconds 40
    }
    # The shell can reuse an HWND or change its active folder. Recheck it
    # immediately before touching Z order and before reporting success.
    if((Match-Target) -ne $hw -or ![LocalMDReveal]::SameGesture($first,$lastInput)){exit 11}
    $shown=[LocalMDReveal]::ShowAboveOnce($hw,$first,$lastInput)
    if($shown -ne 10){exit $shown}
    Start-Sleep -Milliseconds 50
    if((Match-Target) -ne $hw){exit 12}
    if([LocalMDReveal]::GetForegroundWindow() -eq $hw){exit 0}
    if([LocalMDReveal]::GetForegroundWindow() -eq $first -and [LocalMDReveal]::PositionedAhead($hw,$first)){exit 10}
    exit 11
} catch { if($handedOff){exit 12};exit 13 }
