param(
    [Parameter(Mandatory)][ValidateSet('native-form', 'custom-control', 'canvas-gesture')][string]$Scenario,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Run,
    [Parameter(Mandatory)][string]$Journal
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
# Use physical pixels for hit testing; the guest can run at a fractional monitor scale.
Add-Type -Name FixtureDpi -Namespace PiFixture -MemberDefinition '
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);'
[void][PiFixture.FixtureDpi]::SetProcessDpiAwarenessContext([IntPtr]-4)
[Windows.Forms.Application]::EnableVisualStyles()
[Windows.Forms.Application]::SetUnhandledExceptionMode([Windows.Forms.UnhandledExceptionMode]::ThrowException)

$script:state = switch ($Scenario) {
    'native-form' { @{ committed = $null } }
    'custom-control' { @{ enabled = $false; clicks = 0 } }
    'canvas-gesture' { @{ stroke = $null; drawing = $false } }
}
function Save-State {
    $record = @{ scenario = $Scenario; run = $Run; state = $script:state } | ConvertTo-Json -Compress -Depth 6
    [IO.File]::AppendAllText($Journal, $record + "`n")
}

$window = New-Object Windows.Forms.Form
$window.Text = "Structured Input / $Scenario / $Run"
$window.ClientSize = [Drawing.Size]::new(480, 260)
$window.FormBorderStyle = [Windows.Forms.FormBorderStyle]::FixedSingle
$window.MaximizeBox = $false
$window.StartPosition = [Windows.Forms.FormStartPosition]::CenterScreen
$window.BackColor = [Drawing.Color]::FromArgb(242, 245, 249)
$window.Font = [Drawing.Font]::new('Segoe UI', 11)

function Add-Label([string]$Text, [int]$X, [int]$Y) {
    $label = New-Object Windows.Forms.Label
    $label.Text = $Text
    $label.AutoSize = $true
    $label.Location = [Drawing.Point]::new($X, $Y)
    $window.Controls.Add($label)
    return $label
}

switch ($Scenario) {
    'native-form' {
        $menu = New-Object Windows.Forms.MenuStrip
        $file = [Windows.Forms.ToolStripMenuItem]::new('File')
        $publish = [Windows.Forms.ToolStripMenuItem]::new('Publish')
        [void]$file.DropDownItems.Add($publish)
        [void]$menu.Items.Add($file)
        $window.MainMenuStrip = $menu
        $window.Controls.Add($menu)

        [void](Add-Label 'Request name:' 20 48)
        $nameField = New-Object Windows.Forms.TextBox
        $nameField.AccessibleName = 'Request name'
        $nameField.SetBounds(160, 45, 296, 32)
        [void](Add-Label 'Region' 20 105)
        $region = New-Object Windows.Forms.ListBox
        $region.AccessibleName = 'Region'
        $region.SetBounds(160, 102, 296, 76)
        [void]$region.Items.AddRange(@('North', 'South', 'West'))
        $region.SelectedIndex = 0
        $status = Add-Label 'Not published' 20 205
        $window.Controls.AddRange(@($nameField, $region))
        $publish.Add_Click({
            # Read the native single-selection index at commit time, not WinForms' cached SelectedItems.
            $index = $region.SelectedIndex
            $regionName = if ($index -ge 0) { $region.Items[$index] } else { $null }
            $script:state.committed = @{ name = $nameField.Text; region = $regionName }
            $status.Text = "Published: $($nameField.Text) / $regionName"
            Save-State
        })
    }

    'custom-control' {
        [void](Add-Label 'Signal' 20 20)
        $status = Add-Label 'Signal is OFF' 20 174
        $signalPanel = New-Object Windows.Forms.Panel
        # The panel has an accessibility name for inspection, not an Invoke or Toggle pattern.
        $signalPanel.AccessibleName = 'Signal surface'
        $signalPanel.SetBounds(20, 60, 440, 88)
        $window.Controls.Add($signalPanel)
        $accent = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(43, 105, 198))
        $signalPanel.Add_Paint({
            param($sender, $event)
            $g = $event.Graphics
            $g.Clear([Drawing.Color]::FromArgb(224, 230, 238))
            $g.FillRectangle($accent, 225, 5, 210, 78)
            $g.DrawString('OFF', $window.Font, [Drawing.Brushes]::Black, 85, 32)
            $g.DrawString('ON', $window.Font, [Drawing.Brushes]::White, 315, 32)
            $x = if ($script:state.enabled) { 225 } else { 5 }
            $g.DrawRectangle([Drawing.Pens]::Black, $x, 5, 210, 78)
        })
        $signalPanel.Add_MouseClick({
            param($sender, $event)
            if ($event.Button -ne [Windows.Forms.MouseButtons]::Left) { return }
            $script:state.enabled = $event.X -ge 225
            $script:state.clicks++
            $status.Text = if ($script:state.enabled) { 'Signal is ON' } else { 'Signal is OFF' }
            $sender.Invalidate()
            Save-State
        })
    }

    'canvas-gesture' {
        [void](Add-Label 'Stroke canvas' 20 20)
        $status = Add-Label 'No completed stroke' 20 217
        $canvas = New-Object Windows.Forms.Panel
        $canvas.AccessibleName = 'Stroke surface'
        $canvas.SetBounds(20, 52, 440, 150)
        $window.Controls.Add($canvas)
        $green = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(26, 142, 81))
        $blue = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(43, 105, 198))
        $ink = [Drawing.Pen]::new([Drawing.Color]::FromArgb(80, 46, 125), 3)
        $script:points = [Collections.Generic.List[Drawing.Point]]::new()

        $canvas.Add_Paint({
            param($sender, $event)
            $g = $event.Graphics
            $g.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $g.Clear([Drawing.Color]::White)
            $g.DrawRectangle([Drawing.Pens]::LightGray, 0, 0, 439, 149)
            $g.FillEllipse($green, 52, 52, 46, 46)
            $g.FillEllipse($blue, 342, 52, 46, 46)
            if ($script:points.Count -gt 1) { $g.DrawLines($ink, $script:points.ToArray()) }
        })

        function Point-Zone([Drawing.Point]$Point) {
            $dy = $Point.Y - 75
            if ((($Point.X - 75) * ($Point.X - 75)) + $dy * $dy -le 23 * 23) { return 'green' }
            if ((($Point.X - 365) * ($Point.X - 365)) + $dy * $dy -le 23 * 23) { return 'blue' }
            return 'outside'
        }

        $canvas.Add_MouseDown({
            param($sender, $mouse)
            if ($mouse.Button -ne [Windows.Forms.MouseButtons]::Left) { return }
            $script:state.stroke = $null
            $script:state.drawing = $true
            $script:startZone = Point-Zone $mouse.Location
            $script:crossedMiddle = $false
            $script:points.Clear()
            $script:points.Add($mouse.Location)
            $canvas.Capture = $true
            $canvas.Invalidate()
            $status.Text = 'Stroke in progress'
            Save-State
        })
        $canvas.Add_MouseMove({
            param($sender, $mouse)
            if (-not $script:state.drawing -or -not ($mouse.Button -band [Windows.Forms.MouseButtons]::Left)) { return }
            if ($mouse.X -ge 176 -and $mouse.X -le 264 -and $mouse.Y -ge 0 -and $mouse.Y -lt 150) { $script:crossedMiddle = $true }
            $script:points.Add($mouse.Location)
            $canvas.Invalidate()
        })
        $canvas.Add_MouseUp({
            param($sender, $mouse)
            if (-not $script:state.drawing -or $mouse.Button -ne [Windows.Forms.MouseButtons]::Left) { return }
            $script:state.drawing = $false
            $canvas.Capture = $false
            $script:points.Add($mouse.Location)
            $script:state.stroke = @{
                start = $script:startZone; end = (Point-Zone $mouse.Location); crossedMiddle = $script:crossedMiddle
            }
            $canvas.Invalidate()
            $status.Text = "Stroke: $($script:state.stroke.start) to $($script:state.stroke.end)"
            Save-State
        })
        $canvas.Add_MouseCaptureChanged({
            if ($canvas.Capture -or -not $script:state.drawing) { return }
            $script:state.drawing = $false
            $script:points.Clear()
            $canvas.Invalidate()
            $status.Text = 'Stroke interrupted'
            Save-State
        })
    }
}

# Claim a new journal instead of appending to a prior run. No UI action can take place before this record.
[IO.File]::Open($Journal, [IO.FileMode]::CreateNew).Dispose()
Save-State
# The executor can stop this exact run without sending input or force-closing a process.
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 200
$timer.Add_Tick({ if ([IO.File]::Exists("$Journal.stop")) { $window.Close() } })
$timer.Start()
try { [void]$window.ShowDialog() }
catch {
    [IO.File]::WriteAllText("$Journal.error", ($_ | Out-String))
    throw
}
finally {
    $timer.Dispose()
    $window.Dispose()
    [IO.File]::WriteAllText("$Journal.closed", '')
}
