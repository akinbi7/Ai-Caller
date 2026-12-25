# Verifies the overlay window's stealth properties from outside the app.
# Usage: .\scripts\verify-overlay.ps1 [-Title "Meeting Notes"]
param([string]$Title = 'Meeting Notes')

$code = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class WinInspect {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int index);
    [DllImport("user32.dll")] public static extern uint GetWindowLongPtr(IntPtr hWnd, int index);
    [DllImport("user32.dll")] public static extern uint GetWindowDisplayAffinity(IntPtr hWnd, out uint affinity);
    [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

    public const int GWL_EXSTYLE = -20;
    public const int GWL_STYLE = -16;
    public const long WS_EX_TOOLWINDOW = 0x00000080L;
    public const long WS_EX_NOACTIVATE = 0x08000000L;
    public const long WS_EX_APPWINDOW  = 0x00040000L;
    public const uint WDA_NONE = 0x0;
    public const uint WDA_MONITOR = 0x1;
    public const uint WDA_EXCLUDEFROMCAPTURE = 0x11;

    public static string Inspect(string titlePart) {
        var sb = new StringBuilder();
        EnumWindows((hWnd, lParam) => {
            int len = GetWindowTextLength(hWnd);
            if (len == 0) return true;
            var buf = new StringBuilder(len + 1);
            GetWindowText(hWnd, buf, buf.Capacity);
            string t = buf.ToString();
            if (t.IndexOf(titlePart, StringComparison.OrdinalIgnoreCase) >= 0) {
                long ex = (uint)GetWindowLongPtr(hWnd, GWL_EXSTYLE);
                int style = GetWindowLong(hWnd, GWL_STYLE);
                uint pid; GetWindowThreadProcessId(hWnd, out pid);
                uint affinity; GetWindowDisplayAffinity(hWnd, out affinity);
                sb.AppendLine("window: \"" + t + "\"");
                sb.AppendLine("  pid: " + pid);
                sb.AppendLine("  visible: " + IsWindowVisible(hWnd));
                sb.AppendLine("  style: 0x" + style.ToString("X8"));
                sb.AppendLine("  exstyle: 0x" + ((ulong)ex).ToString("X16"));
                sb.AppendLine("  WS_EX_TOOLWINDOW (no Alt-Tab): " + ((ex & WS_EX_TOOLWINDOW) != 0));
                sb.AppendLine("  WS_EX_APPWINDOW (would show in Alt-Tab): " + ((ex & WS_EX_APPWINDOW) != 0));
                sb.AppendLine("  WS_EX_NOACTIVATE: " + ((ex & WS_EX_NOACTIVATE) != 0));
                string aff = affinity == WDA_NONE ? "NONE (VISIBLE IN CAPTURE!)"
                           : affinity == WDA_MONITOR ? "MONITOR (black box on capture)"
                           : affinity == WDA_EXCLUDEFROMCAPTURE ? "EXCLUDEFROMCAPTURE (invisible to capture)"
                           : "unknown(0x" + affinity.ToString("X") + ")";
                sb.AppendLine("  display affinity: " + aff);
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return sb.Length == 0 ? "NO WINDOW FOUND with title containing '" + titlePart + "'" : sb.ToString();
    }
}
"@

Add-Type -TypeDefinition $code -Language CSharp
[WinInspect]::Inspect($Title)