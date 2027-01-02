# Pictures of the main screen. Each one is a line on stdout: its time in milliseconds, its size, the size of the
# whole screen and the picture in base64. Without seconds, it is one PNG. With seconds, it is a row of JPEG pictures.
# A region is x,y,width,height in pixels of the whole screen when its long edge is $Unit.
param([double]$Seconds, [double]$Fps, [int]$Edge, [int]$Unit, [string]$Region)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class AxiScreen {
  [StructLayout(LayoutKind.Sequential)] struct CursorInfo { public int Size; public int Flags; public IntPtr Cursor; public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] struct IconInfo { public bool Icon; public int X; public int Y; public IntPtr Mask; public IntPtr Color; }
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CursorInfo info);
  [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr icon, out IconInfo info);
  [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int w, int h, int step, IntPtr brush, int flags);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr handle);
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
  [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr dc, int mode);
  [DllImport("gdi32.dll")] static extern bool SetBrushOrgEx(IntPtr dc, int x, int y, IntPtr old);
  [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr to, int x, int y, int w, int h, IntPtr from, int fx, int fy, int fw, int fh, int operation);

  // Windows makes the picture small by itself. This is faster than a copy of the whole screen.
  static void Copy(Graphics to, Rectangle area, int w, int h) {
    IntPtr screen = GetDC(IntPtr.Zero), dc = to.GetHdc();
    try {
      SetStretchBltMode(dc, 4); SetBrushOrgEx(dc, 0, 0, IntPtr.Zero);
      if (!StretchBlt(dc, 0, 0, w, h, screen, area.X, area.Y, area.Width, area.Height, 0x40CC0020)) throw new Exception("Windows gives no picture of the screen now. It is possibly locked.");
    } finally { to.ReleaseHdc(dc); ReleaseDC(IntPtr.Zero, screen); }
  }

  static void DrawPointer(Graphics to, Rectangle area, double shrink) {
    var info = new CursorInfo(); info.Size = Marshal.SizeOf(typeof(CursorInfo));
    IconInfo icon;
    if (!GetCursorInfo(ref info) || info.Flags != 1 || !GetIconInfo(info.Cursor, out icon)) return;
    if (icon.Mask != IntPtr.Zero) DeleteObject(icon.Mask);
    if (icon.Color != IntPtr.Zero) DeleteObject(icon.Color);
    var dc = to.GetHdc();
    try { DrawIconEx(dc, (int)((info.X - area.X) * shrink) - icon.X, (int)((info.Y - area.Y) * shrink) - icon.Y, info.Cursor, 0, 0, 0, IntPtr.Zero, 3); }
    finally { to.ReleaseHdc(dc); }
  }

  public static void Run(double seconds, double fps, int edge, int unit, string region) {
    // Without this, Windows gives only a part of a scaled screen.
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    int width = GetSystemMetrics(0), height = GetSystemMetrics(1);
    var area = new Rectangle(0, 0, width, height);
    if (region != "") {
      double scale = Math.Max(1, Math.Max(width, height) / (double)unit);
      var n = Array.ConvertAll(region.Split(','), v => (int)Math.Round(double.Parse(v, System.Globalization.CultureInfo.InvariantCulture) * scale));
      area = Rectangle.Intersect(area, new Rectangle(n[0], n[1], n[2], n[3]));
      if (area.Width < 1 || area.Height < 1) throw new Exception("The region is outside the screen, which is " + Math.Round(width / scale) + "x" + Math.Round(height / scale) + ".");
    }
    double shrink = edge > 0 ? Math.Min(1, edge / (double)Math.Max(area.Width, area.Height)) : 1;
    int w = Math.Max(1, (int)Math.Round(area.Width * shrink)), h = Math.Max(1, (int)Math.Round(area.Height * shrink));
    bool film = seconds > 0;
    var jpeg = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.MimeType == "image/jpeg");
    var quality = new EncoderParameters(1); quality.Param[0] = new EncoderParameter(Encoder.Quality, 90L);
    var clock = Stopwatch.StartNew();
    using (var small = new Bitmap(w, h, PixelFormat.Format24bppRgb))
    using (var to = Graphics.FromImage(small)) {
      for (;;) {
        long at = clock.ElapsedMilliseconds;
        Copy(to, area, w, h);
        if (film) DrawPointer(to, area, shrink);
        using (var bytes = new MemoryStream()) {
          if (film) small.Save(bytes, jpeg, quality); else small.Save(bytes, ImageFormat.Png);
          Console.Out.WriteLine(at + " " + w + "x" + h + " " + width + "x" + height + " " + Convert.ToBase64String(bytes.GetBuffer(), 0, (int)bytes.Length));
          Console.Out.Flush();
        }
        if (clock.ElapsedMilliseconds >= seconds * 1000) return;
        Thread.Sleep((int)Math.Max(0, 1000 / fps - (clock.ElapsedMilliseconds - at)));
      }
    }
  }
}
'@
[AxiScreen]::Run($Seconds, $Fps, $Edge, $Unit, $Region)
