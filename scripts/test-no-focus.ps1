# Acceptance test: the overlay never takes focus when it appears.
# Checks the foreground window is NOT the overlay (and belongs to another process).
param([string]$Title = 'Meeting Notes')

$code = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class FocusTest {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);

    public static string Run(string titlePart) {
        IntPtr hWnd = IntPtr.Zero;
        EnumWindows((h, l) => {
            int len = GetWindowTextLength(h);
            if (len == 0) return true;
            var buf = new StringBuilder(len + 1);
            GetWindowText(h, buf, buf.Capacity);
            if (buf.ToString().IndexOf(titlePart, StringComparison.OrdinalIgnoreCase) >= 0) {
                hWnd = h; return false;
            }
            return true;
        }, IntPtr.Zero);
        if (hWnd == IntPtr.Zero) return "FAIL: overlay window not found";
        if (!IsWindowVisible(hWnd)) return "FAIL: overlay not visible (cannot test focus)";

        IntPtr fg = GetForegroundWindow();
        if (fg == hWnd) return "FAIL: overlay IS the foreground window (stole focus)";

        uint fgPid; GetWindowThreadProcessId(fg, out fgPid);
        uint ovPid; GetWindowThreadProcessId(hWnd, out ovPid);
        if (fgPid == ovPid) return "FAIL: foreground window belongs to the overlay process";
        return string.Format("PASS: overlay visible but foreground window belongs to another process (pid {0})", fgPid);
    }
}
"@

Add-Type -TypeDefinition $code -Language CSharp
[FocusTest]::Run($Title)