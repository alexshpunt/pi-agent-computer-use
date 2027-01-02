# A window of another process inside the test window, as a plugin in its host has one.
param([long]$Parent, [string]$LogFile)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$native = Add-Type -PassThru -Name Native -Namespace Parity -MemberDefinition '
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern IntPtr SetParent(IntPtr child, IntPtr parent);
[DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr window, int index, int value);
[DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);'
[void]$native::SetProcessDPIAware()
$form = New-Object System.Windows.Forms.Form -Property @{
  Text = "Inner window"; FormBorderStyle = "None"; StartPosition = "Manual"; Width = 390; Height = 90; BackColor = "LightBlue"
}
function Add-Log([string]$text) { [IO.File]::AppendAllText($LogFile, "$text`n") }
$button = New-Object System.Windows.Forms.Button -Property @{ Text = "Inner button"; Left = 10; Top = 10; Width = 120; Height = 28 }
$button.add_Click({ Add-Log "inner click" })
$text = New-Object System.Windows.Forms.TextBox -Property @{ AccessibleName = "Inner text"; Left = 150; Top = 12; Width = 200 }
$text.add_TextChanged({ Add-Log "inner text $($text.Text)" })
$form.Controls.AddRange(@($button, $text))
$form.add_Shown({
  # WS_CHILD and WS_VISIBLE
  [void]$native::SetWindowLong($form.Handle, -16, 0x50000000)
  [void]$native::SetParent($form.Handle, [IntPtr]$Parent)
  $form.Location = New-Object System.Drawing.Point 480, 312
  Add-Log "inner window is there"
})
$guard = New-Object System.Windows.Forms.Timer -Property @{ Interval = 1000 }
$guard.add_Tick({ if (-not $native::IsWindow([IntPtr]$Parent)) { [Environment]::Exit(0) } })
$guard.Start()
[void]$form.ShowDialog()
