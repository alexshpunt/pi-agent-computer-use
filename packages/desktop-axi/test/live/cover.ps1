# A window of another program over the whole test window. It writes when it gets and loses the foreground.
param([string]$LogFile)
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form -Property @{ Text = "Desktop axi cover"; WindowState = "Maximized" }
function Add-Log([string]$text) { [IO.File]::AppendAllText($LogFile, "$text`n") }
$box = New-Object System.Windows.Forms.TextBox
$box.add_TextChanged({ Add-Log "cover text $($box.Text)" })
$form.add_MouseDown({ Add-Log "cover mouse" })
$form.Controls.Add($box)
$form.add_Shown({ $form.Activate() })
$user = Add-Type -PassThru -Name User -Namespace Parity -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();'
$script:front = $false
$watch = New-Object System.Windows.Forms.Timer -Property @{ Interval = 15 }
$watch.add_Tick({
  $now = $user::GetForegroundWindow() -eq $form.Handle
  if ($now -ne $script:front) {
    $script:front = $now
    Add-Log $(if ($now) { "cover has the focus" } else { "cover lost the focus" })
  }
})
$watch.Start()
$guard = New-Object System.Windows.Forms.Timer -Property @{ Interval = 1000 }
$guard.add_Tick({ if (-not (Test-Path (Split-Path $LogFile))) { [Environment]::Exit(0) } })
$guard.Start()
[void]$form.ShowDialog()
