using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Windows.Forms;

// Interactive test only. No clipboard access: count the shortcut and show a separate window.
class TrayLab : Form {
    [DllImport("advapi32.dll")]
    static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int size, out int used);

    static bool IsMedium() {
        using (var who = WindowsIdentity.GetCurrent()) {
            int n;
            GetTokenInformation(who.Token, 25, IntPtr.Zero, 0, out n);
            var data = Marshal.AllocHGlobal(n);
            try {
                return GetTokenInformation(who.Token, 25, data, n, out n) &&
                    new SecurityIdentifier(Marshal.ReadIntPtr(data)).Value == "S-1-16-8192";
            } finally { Marshal.FreeHGlobal(data); }
        }
    }

    static string label;
    static TrayLab popup;
    static Form result;
    static void Log(string message) { File.AppendAllText("events.txt", message + Environment.NewLine); }

    protected override bool ProcessCmdKey(ref Message message, Keys key) {
        if (key != (Keys.Control | Keys.V)) return base.ProcessCmdKey(ref message, key);
        Log("Ctrl+V");
        if (result == null) {
            result = new Form { Text = label + " result", StartPosition = FormStartPosition.CenterScreen };
            result.Controls.Add(new Label { Text = "Shortcut received", AutoSize = true });
            result.Show();
        }
        return true;
    }

    [STAThread] static int Main(string[] args) {
        Directory.SetCurrentDirectory(AppDomain.CurrentDomain.BaseDirectory);
        if (!IsMedium()) return 2;
        label = args[0];
        Application.EnableVisualStyles();
        using (var icon = new NotifyIcon { Text = label, Icon = SystemIcons.Information })
        using (var timer = new Timer { Interval = 150 }) {
            icon.MouseClick += (sender, e) => {
                if (e.Button != MouseButtons.Left || popup != null) return;
                Log("tray-left");
                popup = new TrayLab { Text = label + " popup", StartPosition = FormStartPosition.CenterScreen,
                    ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.FixedToolWindow };
                popup.Controls.Add(new Label { Text = "Open test window: Ctrl+V", AutoSize = true });
                popup.Show();
            };
            icon.Visible = true;
            Log("ready");
            var elapsed = Stopwatch.StartNew();
            timer.Tick += (sender, e) => { if (File.Exists("stop") || elapsed.Elapsed.TotalMinutes > 2) Application.ExitThread(); };
            timer.Start();
            Application.Run();
            icon.Visible = false;
        }
        return 0;
    }
}
