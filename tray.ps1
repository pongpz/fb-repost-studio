Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'SilentlyContinue'
$RootDir = $PSScriptRoot
$Url = 'http://localhost:3456'
$StatusUrl = 'http://127.0.0.1:3456/api/status'

# Single-instance check
try {
  $null = Invoke-RestMethod -Uri $StatusUrl -TimeoutSec 2
  Start-Process $Url
  exit 0
} catch {}

# Clean up any stale orphan tray.ps1 processes
Get-CimInstance Win32_Process | Where-Object {
  $_.ProcessId -ne $PID -and $_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*tray.ps1*'
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

$script:NodeProc = $null
$script:IsRestarting = $false

function Start-ServerProc {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'node'
  $psi.Arguments = 'src/server.js'
  $psi.WorkingDirectory = $RootDir
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $script:NodeProc = [System.Diagnostics.Process]::Start($psi)
}

function Stop-ServerProc {
  if ($script:NodeProc -and -not $script:NodeProc.HasExited) {
    try { $script:NodeProc.Kill() } catch {}
  }
  Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq 'node.exe' -and $_.CommandLine -like '*src/server.js*'
  } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

Start-ServerProc

for ($i = 0; $i -lt 15; $i++) {
  Start-Sleep -Milliseconds 400
  try {
    $null = Invoke-RestMethod -Uri $StatusUrl -TimeoutSec 1
    break
  } catch {}
}

Start-Process $Url

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.SystemIcons]::Application
$tray.Text = 'FB Repost Studio (http://localhost:3456)'
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$itemOpen = $menu.Items.Add('Mo giao dien Web (localhost:3456)')
$itemOpen.Add_Click({ Start-Process $Url })

$itemRestart = $menu.Items.Add('Khoi dong lai Server')
$itemRestart.Add_Click({
  $script:IsRestarting = $true
  Stop-ServerProc
  Start-Sleep -Milliseconds 400
  Start-ServerProc
  $script:IsRestarting = $false
})

$itemExit = $menu.Items.Add('Tat FB Repost Studio')
$itemExit.Add_Click({
  Stop-ServerProc
  $tray.Visible = $false
  $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
})

$tray.ContextMenuStrip = $menu
$tray.Add_DoubleClick({ Start-Process $Url })

$watchTimer = New-Object System.Windows.Forms.Timer
$watchTimer.Interval = 3000
$watchTimer.Add_Tick({
  if (-not $script:IsRestarting -and $script:NodeProc -and $script:NodeProc.HasExited) {
    $listening = $false
    try {
      $null = Invoke-RestMethod -Uri $StatusUrl -TimeoutSec 1
      $listening = $true
    } catch {}
    if (-not $listening) {
      $watchTimer.Stop()
      $tray.Visible = $false
      $tray.Dispose()
      [System.Windows.Forms.Application]::Exit()
    }
  }
})
$watchTimer.Start()

[System.Windows.Forms.Application]::Run()
