using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System; using System.Runtime.InteropServices;
public static class PiDisplay {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields;
    public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
    public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct MONITORINFOEX { public int cbSize; public int l, t, r, b, wl, wt, wr, wb; public int dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFOEX info);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool EnumDisplaySettings(string device, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int ChangeDisplaySettingsEx(string device, ref DEVMODE dm, IntPtr hwnd, int flags, IntPtr param);
  static DEVMODE Blank() { var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE)); return dm; }

  public static object Change(Dictionary<string, object> request) {
    object monitor;
    string device;
    if (request.TryGetValue("monitor", out monitor)) {
      var value = (string)monitor;
      long handle = value.StartsWith("0x", StringComparison.OrdinalIgnoreCase)
        ? long.Parse(value.Substring(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture)
        : long.Parse(value, CultureInfo.InvariantCulture);
      var info = new MONITORINFOEX { cbSize = Marshal.SizeOf(typeof(MONITORINFOEX)) };
      if (!GetMonitorInfo(new IntPtr(handle), ref info)) throw new InvalidOperationException("The monitor is gone. Read the displays again.");
      device = info.szDevice;
    } else device = (string)request["device"];

    var current = Blank();
    if (!EnumDisplaySettings(device, -1, ref current)) throw new InvalidOperationException("Cannot read the current mode of " + device + ".");
    int width = Convert.ToInt32(request["width"]), height = Convert.ToInt32(request["height"]);
    var sizes = new HashSet<Tuple<int, int>>();
    DEVMODE? best = null;
    var mode = Blank();
    for (int i = 0; EnumDisplaySettings(device, i, ref mode); i++, mode = Blank()) {
      if (mode.dmBitsPerPel != current.dmBitsPerPel) continue;
      sizes.Add(Tuple.Create(mode.dmPelsWidth, mode.dmPelsHeight));
      if (mode.dmPelsWidth == width && mode.dmPelsHeight == height &&
        (!best.HasValue || mode.dmDisplayFrequency == current.dmDisplayFrequency ||
          (best.Value.dmDisplayFrequency != current.dmDisplayFrequency && mode.dmDisplayFrequency > best.Value.dmDisplayFrequency))) best = mode;
    }
    if (!best.HasValue) {
      var supported = string.Join(", ", sizes.OrderBy(s => s.Item1).ThenBy(s => s.Item2).Select(s => s.Item1 + "x" + s.Item2));
      throw new InvalidOperationException(device + " has no " + width + "x" + height + " mode. Supported: " + supported + ".");
    }
    mode = best.Value;
    mode.dmFields = 0x5C0000;
    int status = ChangeDisplaySettingsEx(device, ref mode, IntPtr.Zero, 0, IntPtr.Zero);
    if (status != 0) throw new InvalidOperationException("Windows refused the mode change (code " + status + ").");
    return new { device = device, previous = new { width = current.dmPelsWidth, height = current.dmPelsHeight },
      current = new { width = mode.dmPelsWidth, height = mode.dmPelsHeight } };
  }
}
