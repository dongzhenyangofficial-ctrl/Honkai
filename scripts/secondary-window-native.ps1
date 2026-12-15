param(
    [ValidateSet('snapshot', 'place')][string]$Action = 'snapshot',
    [long]$WindowId = 0,
    [int]$ExpectedProcessId = 0,
    [string]$TargetProfilePath = '',
    [int]$ExpectedX = 0, [int]$ExpectedY = 0, [int]$ExpectedWidth = 0, [int]$ExpectedHeight = 0,
    [int]$X = 0, [int]$Y = 0, [int]$Width = 0, [int]$Height = 0
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
# This helper only reads window metadata and positions a specifically identified new
# window. It never focuses windows, sends input, reads web contents, or takes screenshots.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class HonkaiWindowLayout {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct MONITORINFOEX {
        public int size; public RECT bounds, work; public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string device;
    }
    public class Box { public int x, y, width, height; }
    public class Display { public string device; public bool primary; public int scalePercent; public Box bounds, work; }
    public class Window {
        public long id; public int processId; public string processPath, className, title;
        public bool visible, minimized, maximized; public Box rect;
    }
    public class Snapshot { public Display[] monitors; public Window[] windows; }
    delegate bool EnumWindowProc(IntPtr hwnd, IntPtr param);
    delegate bool EnumMonitorProc(IntPtr monitor, IntPtr hdc, ref RECT bounds, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowProc callback, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, EnumMonitorProc callback, IntPtr param);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFOEX info);
    [DllImport("shcore.dll")] static extern int GetScaleFactorForMonitor(IntPtr monitor, out int scale);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", SetLastError=true)] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
    static Box BoxOf(RECT rect) { return new Box { x=rect.left, y=rect.top, width=rect.right-rect.left, height=rect.bottom-rect.top }; }
    static IntPtr PhysicalPixels() {
        IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (previous == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        return previous;
    }
    static Window ReadWindow(IntPtr hwnd) {
        var name = new StringBuilder(256); GetClassName(hwnd, name, name.Capacity);
        if (name.ToString() != "Chrome_WidgetWin_1") return null;
        uint processId; GetWindowThreadProcessId(hwnd, out processId);
        string executable;
        using (var process = Process.GetProcessById((int)processId)) {
            if (!String.Equals(process.ProcessName, "chrome", StringComparison.OrdinalIgnoreCase)) return null;
            executable = process.MainModule.FileName;
        }
        var title = new StringBuilder(2048); GetWindowText(hwnd, title, title.Capacity);
        RECT rect; if (!GetWindowRect(hwnd, out rect)) throw new Exception("WINDOW_RECT_UNAVAILABLE");
        return new Window { id=hwnd.ToInt64(), processId=(int)processId, processPath=executable,
            className=name.ToString(), title=title.ToString(), visible=IsWindowVisible(hwnd),
            minimized=IsIconic(hwnd), maximized=IsZoomed(hwnd), rect=BoxOf(rect) };
    }
    public static Snapshot Capture() {
        IntPtr previous = PhysicalPixels();
        try {
            var displays = new List<Display>();
            EnumMonitorProc callback = delegate(IntPtr monitor, IntPtr hdc, ref RECT rect, IntPtr param) {
                var info = new MONITORINFOEX(); info.size=Marshal.SizeOf(info);
                if (!GetMonitorInfo(monitor, ref info)) throw new Exception("MONITOR_INFO_UNAVAILABLE");
                int scale; if (GetScaleFactorForMonitor(monitor, out scale)!=0) throw new Exception("MONITOR_SCALE_UNAVAILABLE");
                displays.Add(new Display { device=info.device, primary=(info.flags & 1)!=0, scalePercent=scale, bounds=BoxOf(info.bounds), work=BoxOf(info.work) });
                return true;
            };
            if (!EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, callback, IntPtr.Zero)) throw new Exception("MONITOR_ENUM_FAILED");
            var windows = new List<Window>();
            EnumWindowProc windowCallback = delegate(IntPtr hwnd, IntPtr param) {
                Window window=ReadWindow(hwnd); if (window != null && window.visible) windows.Add(window); return true;
            };
            if (!EnumWindows(windowCallback, IntPtr.Zero)) throw new Exception("WINDOW_ENUM_FAILED");
            return new Snapshot { monitors=displays.ToArray(), windows=windows.ToArray() };
        } finally { SetThreadDpiAwarenessContext(previous); }
    }
    public static void Place(long id, int expectedProcessId, int x, int y, int width, int height, int expectedX, int expectedY, int expectedWidth, int expectedHeight) {
        if (id<=0 || expectedProcessId<=0 || width<640 || height<480) throw new Exception("INVALID_PLACEMENT_ARGUMENTS");
        IntPtr previous=PhysicalPixels();
        try {
            Window window=ReadWindow(new IntPtr(id));
            if (window==null || window.processId!=expectedProcessId || !window.visible || window.minimized || window.maximized)
                throw new Exception("WINDOW_IDENTITY_OR_STATE_CHANGED");
            if (window.rect.x!=expectedX || window.rect.y!=expectedY || window.rect.width!=expectedWidth || window.rect.height!=expectedHeight)
                throw new Exception("WINDOW_MOVED_SINCE_SECONDARY_VERIFICATION");
            // NOZORDER | NOACTIVATE | NOOWNERZORDER: preserve all existing window ordering.
            if (!SetWindowPos(new IntPtr(id), IntPtr.Zero, x, y, width, height, 0x0004|0x0010|0x0200))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        } finally { SetThreadDpiAwarenessContext(previous); }
    }
}
'@
if ($Action -eq 'place') {
    [HonkaiWindowLayout]::Place($WindowId, $ExpectedProcessId, $X, $Y, $Width, $Height, $ExpectedX, $ExpectedY, $ExpectedWidth, $ExpectedHeight)
}
$snapshot = [HonkaiWindowLayout]::Capture()
$profileProcessIds = @()
if ($TargetProfilePath) {
    $normalizedProfile = $TargetProfilePath.Replace('/', '\').ToLowerInvariant()
    $profileProcessIds = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object {
        $_.CommandLine -and $_.CommandLine.Replace('/', '\').ToLowerInvariant().Contains($normalizedProfile)
    } | ForEach-Object { [int]$_.ProcessId })
}
[pscustomobject]@{monitors=$snapshot.monitors; windows=$snapshot.windows; profileProcessIds=$profileProcessIds} | ConvertTo-Json -Depth 6 -Compress
