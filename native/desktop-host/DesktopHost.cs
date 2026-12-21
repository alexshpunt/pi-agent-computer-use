using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using System.Security;
using Microsoft.Win32;

internal static partial class DesktopHost {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    [STAThread]
    static int Main(string[] args) {
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        try {
            if (args.Length == 2 && args[0] == "write-webview-policy") {
                var request = Parse(Encoding.UTF8.GetString(Convert.FromBase64String(args[1])));
                WriteWebViewPolicy((string)request["app"], (bool)request["enabled"]);
                return 0;
            }
            if (args.Length != 1) throw new ArgumentException("Expected one desktop operation.");
            if (args[0] == "identity") Identity();
            else Console.WriteLine(Json.Serialize(Run(args[0], Parse(Console.In.ReadToEnd()))));
            return 0;
        } catch (Exception error) {
            error = error.GetBaseException();
            Console.Error.WriteLine("{0} (0x{1:X8})", error.Message, error.HResult);
            return 1;
        }
    }

    static Dictionary<string, object> Parse(string text) { return Json.Deserialize<Dictionary<string, object>>(text); }
    static object Optional(Dictionary<string, object> request, string key) {
        object value;
        return request.TryGetValue(key, out value) ? value : null;
    }

    static object Run(string operation, Dictionary<string, object> request) {
        switch (operation) {
            case "display-mode": return PiDisplay.Change(request);
            case "remote-session": return GetSystemMetrics(0x1000) != 0;
            case "close-window": return CloseWindow(Handle(request["window"]), Convert.ToUInt32(request["pid"]), Convert.ToDouble(request["timeoutMs"]));
            case "process-health": return ProcessHealth(Convert.ToInt32(request["pid"]), Handle(Optional(request, "window")));
            case "process-alive": return ProcessAlive(Convert.ToInt32(request["pid"]));
            case "process-security": return ProcessSecurity(Convert.ToUInt32(request["pid"]));
            case "foreground-owner": return ForegroundOwner();
            case "tray-list": return Tray.List();
            case "tray-invoke": return Tray.Invoke(request);
            case "start-process": return StartProcess((string)request["path"], (string)request["arguments"], (Dictionary<string, object>)request["environment"]);
            case "clipboard-image":
                using (Image image = Clipboard.GetImage()) {
                    if (image == null) return false;
                    image.Save((string)request["path"], ImageFormat.Png);
                    return true;
                }
            case "ocr": return PiOcr.Read((string)request["path"]);
            case "webview-policy": return WebViewPolicy((string)request["app"], (bool)request["enabled"]);
            case "record-audio":
                PiLoopback.Record(Convert.ToDouble(request["seconds"], CultureInfo.InvariantCulture), (string)request["path"]);
                return null;
            default: throw new ArgumentException("Unknown desktop operation: " + operation);
        }
    }

    static IntPtr Handle(object id) { return new IntPtr(Convert.ToInt64(id, CultureInfo.InvariantCulture)); }

    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr window);
    [DllImport("user32.dll", EntryPoint = "PostMessageW")] static extern bool PostMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetProp(IntPtr hwnd, string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool SetProp(IntPtr hwnd, string name, IntPtr value);
    [DllImport("kernel32.dll")] static extern void SetLastError(uint error);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr RemoveProp(IntPtr hwnd, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr tokenHandle, int infoClass, IntPtr tokenInformation, int length, out int returnedLength);

    static bool OwnsWindow(IntPtr window, uint pid) {
        uint owner;
        return GetWindowThreadProcessId(window, out owner) != 0 && owner == pid;
    }

    static string CloseWindow(IntPtr window, uint pid, double timeoutMs) {
        if (!OwnsWindow(window, pid)) return "closed";
        if (!PostMessage(window, 0x10, IntPtr.Zero, IntPtr.Zero)) return "refused";
        var clock = Stopwatch.StartNew();
        while (clock.Elapsed.TotalMilliseconds < timeoutMs) {
            if (!OwnsWindow(window, pid)) return "closed";
            Thread.Sleep(100);
        }
        return "open";
    }

    static object ProcessHealth(int pid, IntPtr window) {
        try {
            using (var process = Process.GetProcessById(pid)) {
                return new { pid = pid, name = process.ProcessName,
                    responding = window == IntPtr.Zero ? process.Responding : !IsHungAppWindow(window),
                    memory_mb = Math.Round(process.WorkingSet64 / 1048576.0), cpu_seconds = Math.Round(process.TotalProcessorTime.TotalSeconds, 1) };
            }
        } catch (ArgumentException) { return null; } // Process exited between observation and lookup.
    }

    static object ForegroundOwner() {
        IntPtr window = GetForegroundWindow();
        uint pid;
        if (GetWindowThreadProcessId(window, out pid) == 0) return null;
        try { using (var process = Process.GetProcessById((int)pid)) return new { pid = pid, name = process.ProcessName, window = (long)window }; }
        catch (ArgumentException) { return null; }
    }

    /** Whether a process still exists, so a vanished window can be told apart from an exited app. False is a fact; a throw is not. */
    static object ProcessAlive(int pid) {
        try { using (Process.GetProcessById(pid)) return new { alive = true }; }
        catch (ArgumentException) { return new { alive = false }; }
    }

    // PROCESS_QUERY_INFORMATION, not the LIMITED variant: the limited right intentionally excludes token access, so
    // OpenProcessToken(TOKEN_QUERY) on a handle opened with it fails with access denied (Win32 5).
    const uint ProcessQueryInformation = 0x0400;
    const uint TokenQuery = 0x0008;
    const int TokenIntegrityLevel = 25;

    struct TokenSecurity { public int? Integrity; public bool? Elevated; public bool Readable; public string Denied; public int Win32Error; }

    /** The integrity label RID of a token, or null when it cannot be read. The label is a SID; the RID is its last subauthority. */
    static int? ReadIntegrity(IntPtr token) {
        IntPtr buffer = Marshal.AllocHGlobal(512);
        try {
            int returned;
            if (!GetTokenInformation(token, TokenIntegrityLevel, buffer, 512, out returned)) return null;
            IntPtr sid = Marshal.ReadIntPtr(buffer); // TOKEN_MANDATORY_LABEL.Label (PSID) sits at offset 0.
            byte count = Marshal.ReadByte(sid, 1);
            if (count < 1) return null;
            return Marshal.ReadInt32(sid, 8 + (count - 1) * 4); // revision + count + 6-byte authority, then DWORD subauthorities; integrity RIDs are small positives.
        } finally { Marshal.FreeHGlobal(buffer); }
    }

    static bool? ReadElevation(IntPtr token) {
        IntPtr buffer = Marshal.AllocHGlobal(64);
        try {
            int returned;
            // TokenElevationType (18): Full(2) is the elevated member of a UAC split, Limited(3) the standard-user
            // member, Default(1) a non-split token. TokenElevation (20) proved unreliable here, so read the type.
            if (!GetTokenInformation(token, 18, buffer, 64, out returned)) return null;
            return Marshal.ReadInt32(buffer) == 2;
        } finally { Marshal.FreeHGlobal(buffer); }
    }

    /** Map an integrity RID range to its well-known name; the label carries the lowest RID of the range. */
    static string IntegrityName(int? rid) {
        if (!rid.HasValue) return null;
        int value = rid.Value;
        if (value >= 16384) return "System";
        if (value >= 12288) return "High";
        if (value >= 8192) return "Medium";
        if (value >= 4096) return "Low";
        return "Unknown";
    }

    /**
     * Read a process token's integrity and elevation. Read-only; a denial is reported as Readable=false with the failing
     * step, never guessed. The handle uses PROCESS_QUERY_INFORMATION so the token can be opened; across an integrity
     * boundary that open may itself be denied, which is reported honestly rather than worked around.
     */
    static TokenSecurity ReadTokenSecurity(uint pid) {
        SetLastError(0);
        IntPtr process = OpenProcess(ProcessQueryInformation, false, pid);
        if (process == IntPtr.Zero) return new TokenSecurity { Readable = false, Denied = "open_process", Win32Error = Marshal.GetLastWin32Error() };
        try {
            IntPtr token;
            SetLastError(0);
            if (!OpenProcessToken(process, TokenQuery, out token)) return new TokenSecurity { Readable = false, Denied = "open_token", Win32Error = Marshal.GetLastWin32Error() };
            try { return new TokenSecurity { Integrity = ReadIntegrity(token), Elevated = ReadElevation(token), Readable = true }; }
            finally { CloseHandle(token); }
        } finally { CloseHandle(process); }
    }

    static object ProcessSecurity(uint pid) {
        int session = -1;
        try { using (var process = Process.GetProcessById((int)pid)) session = process.SessionId; }
        catch (ArgumentException) { return null; } // The process exited between discovery and this lookup.
        TokenSecurity security = ReadTokenSecurity(pid);
        return new { pid = (long)pid, session_id = session, integrity = IntegrityName(security.Integrity),
            integrity_rid = security.Integrity, elevated = security.Elevated, readable = security.Readable,
            denied = security.Readable ? null : security.Denied, win32_error = security.Readable ? 0 : security.Win32Error };
    }

    static void Identity() {
        var key = "PiComputerUse." + Guid.NewGuid().ToString("N");
        var owned = new Dictionary<IntPtr, IntPtr>();
        long next = 0;
        try {
            string line;
            while ((line = Console.ReadLine()) != null) {
                try {
                    var request = Parse(line);
                    var window = Handle(request["window_id"]);
                    uint pid = Convert.ToUInt32(request["pid"]);
                    Console.WriteLine(Json.Serialize(Identify(window, pid, Convert.ToBoolean(request["create"]), key, owned, ref next)));
                } catch (Exception error) { Console.WriteLine(Json.Serialize(new { error = error.Message })); }
            }
        } finally {
            foreach (var marker in owned) if (GetProp(marker.Key, key) == marker.Value) RemoveProp(marker.Key, key);
        }
    }

    static object Identify(IntPtr window, uint pid, bool create, string key, Dictionary<IntPtr, IntPtr> owned, ref long next) {
        uint owner;
        if (GetWindowThreadProcessId(window, out owner) == 0)
            return new { identity = (string)null, unavailable = new { reason = "window_unavailable" } };
        if (owner != pid)
            return new { identity = (string)null, unavailable = new { reason = "owner_mismatch" } };
        var value = GetProp(window, key);
        if (value == IntPtr.Zero) {
            if (!create) return new { identity = (string)null, unavailable = new { reason = "marker_missing" } };
            var marker = new IntPtr(++next);
            // .NET Framework does not clear the thread's last error before a SetLastError P/Invoke.
            SetLastError(0);
            if (!SetProp(window, key, marker)) {
                int code = Marshal.GetLastWin32Error();
                var unavailable = new Dictionary<string, object> {
                    { "reason", "marker_write_failed" }, { "operation", "SetProp" }, { "win32_error", unchecked((uint)code) }
                };
                // Access denied writing a window property is almost always UIPI: the target belongs to a process at a
                // higher integrity level than this host. Name both sides when the tokens can be read; never guess.
                if (code == 5) {
                    TokenSecurity target = ReadTokenSecurity(pid);
                    TokenSecurity host = ReadTokenSecurity((uint)Process.GetCurrentProcess().Id);
                    if (target.Readable) { unavailable["target_integrity"] = IntegrityName(target.Integrity); unavailable["target_elevated"] = target.Elevated; }
                    if (host.Readable) unavailable["host_integrity"] = IntegrityName(host.Integrity);
                }
                return new { identity = (string)null, unavailable };
            }
            owned[window] = value = marker;
        }
        return new { identity = key + ":" + pid + ":" + value.ToInt64() };
    }

    const string WebViewKey = @"Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments";
    const string WebViewArgument = "--remote-debugging-port=0";

    static void WriteWebViewPolicy(string app, bool enabled) {
        using (var key = enabled ? Registry.CurrentUser.CreateSubKey(WebViewKey) : Registry.CurrentUser.OpenSubKey(WebViewKey, true)) {
            if (enabled) key.SetValue(app, WebViewArgument, RegistryValueKind.String);
            else if (key != null) key.DeleteValue(app, false);
        }
    }

    static object WebViewPolicy(string app, bool enabled) {
        try { WriteWebViewPolicy(app, enabled); }
        catch (Exception error) {
            if (!(error is SecurityException) && !(error is UnauthorizedAccessException)) throw;
            // Only this specific registry operation is elevated; the person still approves it on the secure desktop.
            var request = Convert.ToBase64String(Encoding.UTF8.GetBytes(Json.Serialize(new { app = app, enabled = enabled })));
            using (var process = Process.Start(new ProcessStartInfo(Process.GetCurrentProcess().MainModule.FileName,
                "write-webview-policy " + request) { UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden })) {
                process.WaitForExit();
                if (process.ExitCode != 0) throw new InvalidOperationException("The elevated change failed with exit code " + process.ExitCode + ".");
            }
        }
        using (var key = Registry.CurrentUser.OpenSubKey(WebViewKey)) return key == null ? null : key.GetValue(app);
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo {
        public int cb;
        public string reserved, desktop, title;
        public int x, y, xSize, ySize, xCount, yCount, fill, flags;
        public short show, reservedSize;
        public IntPtr reservedBytes, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public int pid, threadId; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcess(string application, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity,
        bool inheritHandles, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    static int StartProcess(string executable, string arguments, Dictionary<string, object> environment) {
        foreach (var variable in environment) Environment.SetEnvironmentVariable(variable.Key, (string)variable.Value);
        var cmd = new StringBuilder("\"" + executable + "\"" + (arguments.Length == 0 ? "" : " " + arguments));
        var startup = new StartupInfo { cb = Marshal.SizeOf(typeof(StartupInfo)) };
        ProcessInfo process;
        // No inherited pipe handles: the new app must not keep this request's stdout/stderr open.
        if (!CreateProcess(executable, cmd, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref startup, out process))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        CloseHandle(process.thread);
        CloseHandle(process.process);
        return process.pid;
    }
}
