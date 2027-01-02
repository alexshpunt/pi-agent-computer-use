# A window with one control of each kind, to try desktop-axi on a real desktop.
# It writes what it receives into the text "Log" at its lower edge, and also into the file LogFile.
param([string]$Title = "Desktop axi test", [string]$LogFile = "")
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
if ($LogFile) {
  # So a point of the picture is a point of the window, also on a screen with large text.
  $dpi = Add-Type -PassThru -Name Dpi -Namespace Parity -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
  [void]$dpi::SetProcessDPIAware()
}
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form -Property @{ Text = $Title; Width = 900; Height = 640 }
$log = New-Object System.Windows.Forms.TextBox -Property @{
  Name = "Log"; AccessibleName = "Log"; ReadOnly = $true; Multiline = $true; Dock = "Bottom"; Height = 110
}
$script:lines = New-Object System.Collections.Generic.List[string]
function Add-Log([string]$text) {
  $script:lines.Add($text)
  if ($LogFile) { [IO.File]::AppendAllText($LogFile, "$text`n") }
  $log.Text = ($script:lines | Select-Object -Last 6) -join "`r`n"
}
function Add-Control($type, $name, $x, $y, $width, $height) {
  $control = New-Object "System.Windows.Forms.$type" -Property @{
    Name = $name; AccessibleName = $name; Left = $x; Top = $y; Width = $width; Height = $height
  }
  $form.Controls.Add($control)
  $control
}
$menu = New-Object System.Windows.Forms.MenuStrip
$file = New-Object System.Windows.Forms.ToolStripMenuItem "&File"
$saveAs = New-Object System.Windows.Forms.ToolStripMenuItem "Save &as..."
$saveAs.add_Click({ Add-Log "menu save as" })
[void]$file.DropDownItems.Add($saveAs)
[void]$menu.Items.Add($file)

$name = Add-Control TextBox "Name" 10 40 250 24
$password = Add-Control TextBox "Password" 10 70 250 24
$password.UseSystemPasswordChar = $true
$agree = Add-Control CheckBox "Agree" 10 100 120 24
$agree.Text = "Agree"
$agree.add_CheckedChanged({ Add-Log "agree $($agree.Checked)" })
$locked = Add-Control Button "Locked" 140 100 120 28
$locked.Text = "Locked"; $locked.Enabled = $false
$ask = Add-Control Button "Ask" 10 135 120 28
$ask.Text = "Ask"
$ask.add_Click({ Add-Log "answer $([System.Windows.Forms.MessageBox]::Show($form, 'Go on?', 'Question', 'YesNo'))" })
$slow = Add-Control Button "Slow" 140 135 120 28
$slow.Text = "Slow"
$timer = New-Object System.Windows.Forms.Timer -Property @{ Interval = 1500 }
$timer.add_Tick({ $timer.Stop(); Add-Log "slow work is ready" })
$slow.add_Click({ $timer.Start() })
$color = Add-Control ComboBox "Color" 10 170 250 24
$color.DropDownStyle = "DropDownList"
[void]$color.Items.AddRange(@("Red", "Green", "Blue"))
$color.add_SelectedIndexChanged({ Add-Log "color $($color.Text)" })
$list = Add-Control ListBox "Items" 10 205 250 200
1..100 | ForEach-Object { [void]$list.Items.Add("Item $_") }
$list.add_SelectedIndexChanged({ Add-Log "list $($list.Text)" })
$tree = Add-Control TreeView "Tree" 270 205 200 200
$root = $tree.Nodes.Add("Root"); [void]$root.Nodes.Add("Leaf A"); [void]$root.Nodes.Add("Leaf B")
$tree.add_AfterSelect({ Add-Log "tree $($tree.SelectedNode.Text)" })
$canvas = Add-Control Panel "Canvas" 480 40 390 265
$canvas.BackColor = "White"
$canvas.add_MouseDown({ Add-Log "down $($_.Button) $($_.X),$($_.Y) x$($_.Clicks) $([System.Windows.Forms.Control]::ModifierKeys)" })
$canvas.add_MouseUp({ Add-Log "up $($_.Button) $($_.X),$($_.Y)" })
$canvas.add_MouseWheel({ Add-Log "wheel $($_.Delta) $($_.X),$($_.Y)" })
$canvas.add_MouseEnter({ Add-Log "mouse enters" })
$name.add_KeyDown({ if ($_.Control -or $_.KeyCode -eq "Return") { Add-Log "key $($_.KeyData)" } })
$tabs = Add-Control TabControl "Tabs" 270 40 200 155
"First", "Second", "Third" | ForEach-Object { $tabs.TabPages.Add($_) }
$tabs.add_SelectedIndexChanged({ Add-Log "tab $($tabs.SelectedTab.Text)" })
$form.Controls.Add($log)
$form.Controls.Add($menu)
$form.MainMenuStrip = $menu
$form.add_FormClosing({
  if ($name.Text -and [System.Windows.Forms.MessageBox]::Show($form, "Close without saving?", "Unsaved", "YesNo") -eq "No") { $_.Cancel = $true }
})
if ($LogFile) {
  $name.add_TextChanged({ Add-Log "name $($name.Text)" })
  $form.add_SizeChanged({ Add-Log "state $($form.WindowState) $($form.Width)x$($form.Height)" })
  $form.add_LocationChanged({ Add-Log "at $($form.Left),$($form.Top)" })
  $tree.add_MouseEnter({ Add-Log "mouse enters the tree" })
  $form.add_Shown({
    $inner = Join-Path $PSScriptRoot "embedded.ps1"
    Start-Process powershell.exe -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$inner`" -Parent $($form.Handle) -LogFile `"$LogFile`""
  })
  # The test removes the folder at its end, also when it cannot close the window.
  $guard = New-Object System.Windows.Forms.Timer -Property @{ Interval = 1000 }
  $guard.add_Tick({ if (-not (Test-Path (Split-Path $LogFile))) { [Environment]::Exit(0) } })
  $guard.Start()
  $list.add_MouseWheel({ Add-Log "list wheel $($_.Delta)" })
}
[void]$form.ShowDialog()
