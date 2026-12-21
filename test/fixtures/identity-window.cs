using System;
using System.Windows.Forms;

internal static class IdentityWindow {
    [STAThread]
    static void Main() {
        using (var window = new Form()) {
            Console.WriteLine(window.Handle.ToInt64());
            Console.ReadLine(); // Keep the hidden HWND alive until the test closes stdin.
        }
    }
}
