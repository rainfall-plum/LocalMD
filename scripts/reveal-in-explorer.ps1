# Run only for a validated, explicit owner-side reveal request. No persistent helper.
param([Parameter(Mandatory=$true)][string]$Target,[ValidateSet('folder','select')][string]$Mode='folder')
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
    $browser=[LocalMDReveal]::Browser($first)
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
    if(!$browser -or !$lastInput -or [LocalMDReveal]::InputTick() -ne $lastInput -or [LocalMDReveal]::GetForegroundWindow() -ne $first){exit 11}
    if([LocalMDReveal]::IsIconic($hw)){[void][LocalMDReveal]::ShowWindowAsync($hw,9)}
    [void][LocalMDReveal]::SetForegroundWindow($hw)
    for($i=0;$i -lt 8;$i++){
        if([LocalMDReveal]::GetForegroundWindow() -eq $hw -and ![LocalMDReveal]::IsIconic($hw)){exit 0}
        Start-Sleep -Milliseconds 40
    }
    exit 11
} catch { if($handedOff){exit 12};exit 13 }
