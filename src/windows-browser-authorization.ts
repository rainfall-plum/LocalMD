import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import path from 'node:path'
import {isLocalAuthorizationLink} from './local-control.js'

// Fixed local GUI; neither its arguments nor a temporary file contain a ticket.
// Only a click on the button requests a fresh ticket from the parent launcher.
const dialog=String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object Windows.Forms.Form
$form.Text = 'LocalMD - 授权本机浏览器'
$form.StartPosition = 'CenterScreen'
$form.ClientSize = [Drawing.Size]::new(500, 226)
$form.AutoScaleMode = 'Font'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.Font = [Drawing.Font]::new('Microsoft YaHei UI', 9)
$label = New-Object Windows.Forms.Label
$label.SetBounds(16, 14, 468, 60)
$label.Text = "先打开需要授权的本机浏览器。点击下方按钮，在该浏览器的地址栏粘贴并访问链接。每个链接仅能使用一次，30 秒内有效；请勿分享。"
$form.Controls.Add($label)
$copy = New-Object Windows.Forms.Button
$copy.Text = '生成并复制链接'
$copy.SetBounds(16, 82, 164, 34)
$form.Controls.Add($copy)
$linkBox = New-Object Windows.Forms.TextBox
$linkBox.ReadOnly = $true
$linkBox.SetBounds(16, 128, 468, 24)
$form.Controls.Add($linkBox)
$status = New-Object Windows.Forms.Label
$status.SetBounds(16, 166, 355, 46)
$status.Text = '还未生成授权链接。'
$form.Controls.Add($status)
$close = New-Object Windows.Forms.Button
$close.Text = '关闭'
$close.DialogResult = 'Cancel'
$close.SetBounds(396, 174, 88, 34)
$form.Controls.Add($close)
$form.CancelButton = $close
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 250
$script:expires = [DateTime]::MinValue
$script:copied = $false
$timer.Add_Tick({
    $remaining = [int][Math]::Ceiling(($script:expires - [DateTime]::UtcNow).TotalSeconds)
    if ($remaining -le 0) {
        $timer.Stop()
        $linkBox.Clear()
        $status.Text = '链接已过期，可重新生成。'
    } elseif ($script:copied) {
        $status.Text = "已复制，剩余 $remaining 秒。请在目标浏览器地址栏粘贴。"
    } else { $status.Text = "请手工复制上方链接，剩余 $remaining 秒。" }
})
$copy.Add_Click({
    $copy.Enabled = $false
    $timer.Stop()
    $linkBox.Clear()
    try {
        [Console]::Out.WriteLine('copy')
        [Console]::Out.Flush()
        $link = [Console]::In.ReadLine()
        if (!$link -or $link -notmatch '^http://127\.0\.0\.1:[1-9][0-9]{0,4}/#[-_A-Za-z0-9]{43}$') {
            $status.Text = '服务未就绪或版本不支持授权，请重试。'
            return
        }
        $script:expires = [DateTime]::UtcNow.AddSeconds(29)
        $linkBox.Text = $link
        $script:copied = $false
        try { [Windows.Forms.Clipboard]::SetText($link); $script:copied = $true }
        catch { $linkBox.Focus(); $linkBox.SelectAll() }
        $status.Text = $(if ($script:copied) { '已复制，请立即在目标浏览器地址栏粘贴。' } else { '剪贴板不可用，请手工复制上方链接。' })
        $timer.Start()
    } catch { $status.Text = '暂时无法生成授权链接，请重试。' }
    finally { $copy.Enabled = $true }
})
$form.Add_FormClosed({ $timer.Stop(); $linkBox.Clear() })
try { [void]$form.ShowDialog() } finally { $timer.Dispose(); $form.Dispose() }
`

/** Display a local-only consent dialog. Its stdout carries requests, not secrets.
 * Only the anonymous stdin pipe of this child receives the generated links. */
export function showBrowserAuthorization(getTicket:()=>Promise<string>,signal?:AbortSignal):Promise<void>{
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){resolve();return}
    const ps=path.win32.join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe')
    const encoded=Buffer.from(dialog,'utf16le').toString('base64')
    const child=spawn(ps,['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',encoded],
      {windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']})
    const lines=createInterface({input:child.stdout})
    let ended=false,pending=false
    const cancel=()=>child.kill()
    const cleanup=()=>{ended=true;lines.close();signal?.removeEventListener('abort',cancel)}
    child.stdin.on('error',()=>{/* Dialog may close while a request is in flight. */})
    signal?.addEventListener('abort',cancel,{once:true})
    lines.on('line',line=>{
      if(line!=='copy'||ended||pending)return
      pending=true
      void (async()=>{
        let answer='unavailable'
        try{
          const link=await getTicket()
          if(isLocalAuthorizationLink(link))answer=link
        }catch{/* The dialog reports generic failure, never logs a link. */}
        finally{pending=false}
        if(!ended&&!child.stdin.destroyed)child.stdin.write(answer+'\n')
      })()
    })
    child.once('error',()=>{cleanup();reject(Error('无法打开本机浏览器授权窗口。'))})
    child.once('close',code=>{
      cleanup()
      if(code===0||signal?.aborted)resolve()
      else reject(Error('无法打开本机浏览器授权窗口。'))
    })
  })
}
