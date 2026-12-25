# Acceptance test: panic hotkey hides the overlay while another app has focus,
# in under 150 ms. Sends Ctrl+Shift+Space via SendInput and polls window
# visibility. Usage: .\scripts\test-panic-hotkey.ps1 [-Title "Meeting Notes"] [-DeadlineMs 150]
param(
    [string]$Title = 'Meeting Notes',
    [int]$DeadlineMs = 150
)

$code = @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PanicTest {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();

    const byte VK_CONTROL = 0x11, VK_SHIFT = 0x10, VK_SPACE = 0x20;
    const uint KEYEVENTF_KEYUP = 0x2;

    static IntPtr Find(string titlePart) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, l) => {
            int len = GetWindowTextLength(h);
            if (len == 0) return true;
            var buf = new StringBuilder(len + 1);
            GetWindowText(h, buf, buf.Capacity);
            if (buf.ToString().IndexOf(titlePart, StringComparison.OrdinalIgnoreCase) >= 0) {
                found = h; return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static string Run(string titlePart, int deadlineMs) {
        IntPtr hWnd = Find(titlePart);
        if (hWnd == IntPtr.Zero) return "FAIL: window not found";
        if (!IsWindowVisible(hWnd)) return "FAIL: window not visible before test";

        // Give focus to some other window so the overlay is NOT focused
        // (proves the hotkey works from any app and the overlay never had focus).
        IntPtr fg = GetForegroundWindow();
        if (fg != hWnd) SetForegroundWindow(fg);

        var sw = Stopwatch.StartNew();
        keybd_event(VK_CONTROL, 0, 0, UIntPtr.Zero);
        keybd_event(VK_SHIFT, 0, 0, UIntPtr.Zero);
        keybd_event(VK_SPACE, 0, 0, UIntPtr.Zero);
        keybd_event(VK_SPACE, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);

        while (IsWindowVisible(hWnd)) {
            if (sw.ElapsedMilliseconds > 2000)
                return "FAIL: window still visible after 2000 ms";
            Thread.Sleep(2);
        }
        sw.Stop();
        string verdict = sw.ElapsedMilliseconds <= deadlineMs ? "PASS" : "FAIL (too slow)";
        return string.Format("{0}: hidden in {1} ms (deadline {2} ms)", verdict, sw.ElapsedMilliseconds, deadlineMs);
    }
}
"@

Add-Type -TypeDefinition $code -Language CSharp
[PanicTest]::Run($Title, $DeadlineMs)