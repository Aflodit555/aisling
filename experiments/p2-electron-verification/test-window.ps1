param(
  [Parameter(Mandatory=$true)][string]$ControlFile
)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win32Focus {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  public static void ForceForeground(IntPtr hWnd) {
    IntPtr fg = GetForegroundWindow();
    uint fgPid;
    uint fgTid = GetWindowThreadProcessId(fg, out fgPid);
    uint curTid = GetCurrentThreadId();
    if (fgTid != 0 && fgTid != curTid) {
      AttachThreadInput(fgTid, curTid, true);
      SetForegroundWindow(hWnd);
      BringWindowToTop(hWnd);
      AttachThreadInput(fgTid, curTid, false);
    } else {
      SetForegroundWindow(hWnd);
      BringWindowToTop(hWnd);
    }
  }
}
"@

$form = New-Object System.Windows.Forms.Form
$form.Text = "Aisling Synthetic Build Monitor"
$form.Size = New-Object System.Drawing.Size(760, 460)
$form.StartPosition = "CenterScreen"
$form.BackColor = [System.Drawing.Color]::FromArgb(24, 24, 28)

$banner = New-Object System.Windows.Forms.Panel
$banner.Location = New-Object System.Drawing.Point(24, 20)
$banner.Size = New-Object System.Drawing.Size(696, 140)
$banner.BackColor = [System.Drawing.Color]::FromArgb(0, 200, 83)

$bannerLabel = New-Object System.Windows.Forms.Label
$bannerLabel.Text = "STATUS: OK"
$bannerLabel.Font = New-Object System.Drawing.Font("Segoe UI", 30, [System.Drawing.FontStyle]::Bold)
$bannerLabel.ForeColor = [System.Drawing.Color]::White
$bannerLabel.AutoSize = $false
$bannerLabel.Dock = [System.Windows.Forms.DockStyle]::Fill
$bannerLabel.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
$banner.Controls.Add($bannerLabel)
$form.Controls.Add($banner)

$logLabel = New-Object System.Windows.Forms.Label
$logLabel.Location = New-Object System.Drawing.Point(24, 180)
$logLabel.Size = New-Object System.Drawing.Size(696, 220)
$logLabel.Font = New-Object System.Drawing.Font("Consolas", 13)
$logLabel.BackColor = [System.Drawing.Color]::FromArgb(32, 34, 40)
$logLabel.ForeColor = [System.Drawing.Color]::FromArgb(230, 235, 240)
$logLabel.Padding = New-Object System.Windows.Forms.Padding(12)
$logLabel.Text = "BUILD_ID=4821`r`nPIPELINE=aisling-stage-web`r`nSTATUS=OK`r`nWARNING: cache miss on module_alpha (fallback 120ms)`r`nERRORS=0"
$form.Controls.Add($logLabel)

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 200
$lastState = "state1"
$timer.Add_Tick({
  if (Test-Path $ControlFile) {
    $cmd = (Get-Content $ControlFile -Raw).Trim()
    if ($cmd -eq "exit") {
      $timer.Stop()
      $form.Close()
    } elseif ($cmd -eq "state2" -and $lastState -ne "state2") {
      $lastState = "state2"
      $banner.BackColor = [System.Drawing.Color]::FromArgb(213, 0, 0)
      $bannerLabel.Text = "STATUS: FAILED"
      $logLabel.Text = "BUILD_ID=4822`r`nPIPELINE=aisling-stage-web`r`nSTATUS=FAILED`r`nERROR: timeout on module_beta after 5000ms`r`nERRORS=1"
    } elseif ($cmd -eq "state1" -and $lastState -ne "state1") {
      $lastState = "state1"
      $banner.BackColor = [System.Drawing.Color]::FromArgb(0, 200, 83)
      $bannerLabel.Text = "STATUS: OK"
      $logLabel.Text = "BUILD_ID=4821`r`nPIPELINE=aisling-stage-web`r`nSTATUS=OK`r`nWARNING: cache miss on module_alpha (fallback 120ms)`r`nERRORS=0"
    }
  }
})
$timer.Start()

$form.Add_Shown({
  $form.WindowState = [System.Windows.Forms.FormWindowState]::Normal
  [Win32Focus]::ForceForeground($form.Handle) | Out-Null
})

[void]$form.ShowDialog()
