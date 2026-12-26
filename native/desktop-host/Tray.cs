using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Automation;

internal static partial class DesktopHost {
    // Only Explorer's notification UI, not the adjacent running-app buttons or arbitrary HWNDs.
    static class Tray {
        [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string className, string caption);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);

        static IntPtr Root(string surface, out uint pid) {
            var hwnd = FindWindow(surface == "taskbar" ? "Shell_TrayWnd" : "TopLevelWindowForOverflowXamlIsland", null);
            if (GetWindowThreadProcessId(GetShellWindow(), out pid) == 0 || pid == 0 || hwnd == IntPtr.Zero ||
                !OwnsWindow(hwnd, pid) || !IsWindowVisible(hwnd)) return IntPtr.Zero;
            return hwnd;
        }

        static IEnumerable<AutomationElement> Buttons(IntPtr hwnd, uint pid) {
            var root = AutomationElement.FromHandle(hwnd);
            var filter = new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
                new PropertyCondition(AutomationElement.ClassNameProperty, "SystemTray.NormalButton"));
            foreach (AutomationElement e in root.FindAll(TreeScope.Descendants, filter)) {
                var info = e.Current;
                if (info.ProcessId != pid || info.IsOffscreen || !info.IsEnabled || String.IsNullOrWhiteSpace(info.Name)) continue;
                if (info.AutomationId != "NotifyItemIcon" && info.AutomationId != "SystemTrayIcon") continue;
                if (true.Equals(e.GetCurrentPropertyValue(AutomationElement.IsInvokePatternAvailableProperty))) yield return e;
            }
        }

        static string RuntimeId(AutomationElement e) { return String.Join(".", e.GetRuntimeId()); }

        internal static object List() {
            var rows = new List<object>();
            foreach (var surface in new[] { "taskbar", "overflow" }) {
                uint pid;
                var hwnd = Root(surface, out pid);
                if (hwnd == IntPtr.Zero) continue;
                foreach (var e in Buttons(hwnd, pid)) {
                    rows.Add(new { pid = pid, window_id = hwnd.ToInt64(), surface = surface, name = e.Current.Name,
                        automation_id = e.Current.AutomationId, runtime_id = RuntimeId(e) });
                }
            }
            return rows;
        }

        // A stale or absent button is a clean refusal. Errors after Invoke starts are unknown, never retried.
        internal static bool Invoke(Dictionary<string, object> request) {
            var surface = (string)request["surface"];
            uint pid;
            var hwnd = Root(surface, out pid);
            if (hwnd == IntPtr.Zero || hwnd != Handle(request["window_id"]) || pid != Convert.ToUInt32(request["pid"])) return false;
            var parts = ((string)request["identity"]).Split(':');
            long marker;
            if (parts.Length != 3 || !parts[0].StartsWith("PiComputerUse.", StringComparison.Ordinal) || parts[1] != pid.ToString() ||
                !long.TryParse(parts[2], out marker) || marker <= 0) return false;
            AutomationElement match = null;
            foreach (var e in Buttons(hwnd, pid)) {
                if (e.Current.Name != (string)request["name"] || e.Current.AutomationId != (string)request["automation_id"] ||
                    RuntimeId(e) != (string)request["runtime_id"]) continue;
                if (match != null) return false;
                match = e;
            }
            object pattern;
            if (match == null || !match.TryGetCurrentPattern(InvokePattern.Pattern, out pattern) || match.Current.IsOffscreen ||
                !match.Current.IsEnabled || match.Current.Name != (string)request["name"]) return false;
            uint owner;
            if (Root(surface, out owner) != hwnd || owner != pid || GetProp(hwnd, parts[0]).ToInt64() != marker) return false;
            ((InvokePattern)pattern).Invoke();
            return true;
        }
    }
}
