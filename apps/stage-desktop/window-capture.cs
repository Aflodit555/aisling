using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Windows.Automation;

public static class AislingWindowCapture {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int bytes);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    delegate bool EnumWindowsProc(IntPtr window, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc callback, IntPtr param);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [StructLayout(LayoutKind.Sequential)] struct Message { public IntPtr Window; public uint Kind; public UIntPtr WParam; public IntPtr LParam; public uint Time; public int X, Y; public uint Private; }
    delegate void WindowEvent(IntPtr hook, uint kind, IntPtr window, int objectId, int childId, uint threadId, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WindowEvent callback, uint pid, uint thread, uint flags);
    [DllImport("user32.dll")] static extern int GetMessage(out Message message, IntPtr window, uint min, uint max);

    static readonly Dictionary<IntPtr, long> generations = new Dictionary<IntPtr, long>();
    static readonly object generationLock = new object();
    static long generation;
    static bool tracking;
    static uint stagePid;
    static IntPtr lastFocus, lastExternal;
    static string lastExternalIdentity;
    static long handoffAt;
    static long taskbarAt;
    static long focusVersion;
    static long focusChangedAt;
    static Task<string> userText;
    static readonly WindowEvent windowEvent = (hook, kind, window, objectId, childId, thread, time) => {
        if (kind == 3) { TrackFocus(window, time); return; }
        if (window == IntPtr.Zero || objectId != 0 || childId != 0) return;
        lock (generationLock) { generations.Remove(window); }
    };

    static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }

    enum FocusKind { External, Invalid, Stage, Taskbar, Shell }

    static FocusKind ClassifyFocus(IntPtr window) {
        uint pid, shellPid;
        if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out pid) == 0) return FocusKind.Invalid;
        if (pid == stagePid) return FocusKind.Stage;
        var shell = GetShellWindow();
        if (window == shell) return FocusKind.Shell;
        if (shell != IntPtr.Zero && GetWindowThreadProcessId(shell, out shellPid) != 0 && pid == shellPid) {
            var name = new StringBuilder(256);
            if (GetClassName(window, name, name.Capacity) == 0) return FocusKind.Invalid;
            switch (name.ToString()) {
                case "Shell_TrayWnd":
                case "Shell_SecondaryTrayWnd":
                case "TopLevelWindowForOverflowXamlIsland": return FocusKind.Taskbar;
                case "Progman":
                case "WorkerW": return FocusKind.Shell;
            }
        }
        return FocusKind.External;
    }

    static void ClearHandoff() {
        lastExternal = IntPtr.Zero;
        lastExternalIdentity = null;
        handoffAt = 0;
    }

    static void TrackFocus(IntPtr window, uint eventTime = 0) {
        if (window == IntPtr.Zero) return;
        lock (generationLock) {
            if (window == lastFocus) return;
            int eventAge = unchecked(Environment.TickCount - (int)eventTime);
            focusChangedAt = eventTime == 0 ? 0 : Now() - Math.Max(0, eventAge);
            long at = focusChangedAt == 0 ? Now() : focusChangedAt;
            var kind = ClassifyFocus(window);
            if (kind == FocusKind.Taskbar) {
                if (taskbarAt == 0) taskbarAt = at;
            } else if (kind == FocusKind.Stage) {
                // Explorer can briefly take focus while clicking the Stage taskbar button.
                bool viaTaskbar = taskbarAt != 0 && at >= taskbarAt && at - taskbarAt <= 2000;
                if (lastExternalIdentity != null && (lastFocus == lastExternal || viaTaskbar)) {
                    if (handoffAt == 0) handoffAt = at;
                } else if (taskbarAt != 0) {
                    ClearHandoff();
                }
                taskbarAt = 0;
            } else {
                taskbarAt = 0;
                ClearHandoff();
                uint pid;
                Rect rect;
                if (kind == FocusKind.External && Eligible(window, stagePid, out pid, out rect, false)) {
                    lastExternal = window;
                    try { lastExternalIdentity = Identity(window, pid); }
                    catch (Exception) { /* A window that exited during the event cannot be selected. */ }
                }
            }
            lastFocus = window;
            focusVersion++;
            Monitor.PulseAll(generationLock);
        }
    }

    static void TrackLifetimes(uint ownPid) {
        stagePid = ownPid;
        using (var started = new ManualResetEvent(false)) {
            var listener = new Thread(() => {
                tracking = SetWinEventHook(0x8000, 0x8001, IntPtr.Zero, windowEvent, 0, 0, 2) != IntPtr.Zero;
                if (tracking && SetWinEventHook(3, 3, IntPtr.Zero, windowEvent, 0, 0, 0) != IntPtr.Zero)
                    TrackFocus(GetForegroundWindow());
                started.Set();
                if (tracking) { Message message; while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) { } }
            });
            listener.IsBackground = true;
            listener.Start();
            started.WaitOne();
        }
    }

    const int GridWidth = 96, GridHeight = 64, MaxImageBytes = 400000;
    const int DwmCloaked = 14;
    // Every caller verifies the window, including its display protection, around acquisition.
    static bool Eligible(IntPtr window, uint ownPid, out uint pid, out Rect rect, bool foreground = true, bool protect = true) {
        rect = new Rect(); pid = 0;
        uint affinity;
        int cloaked;
        return window != IntPtr.Zero && (!foreground || window == GetForegroundWindow()) && IsWindowVisible(window) && !IsIconic(window)
            && GetWindowThreadProcessId(window, out pid) != 0 && pid != 0 && pid != ownPid
            && (!protect || (GetWindowDisplayAffinity(window, out affinity) && affinity == 0))
            && DwmGetWindowAttribute(window, DwmCloaked, out cloaked, sizeof(int)) == 0 && cloaked == 0
            && GetWindowRect(window, out rect);
    }

    static string Identity(IntPtr window, uint pid) {
        if (!tracking) return null;
        uint owner;
        uint thread = GetWindowThreadProcessId(window, out owner);
        if (thread == 0 || owner != pid) return null;
        using (var process = Process.GetProcessById((int)pid)) {
            var stamp = process.StartTime.ToUniversalTime().Ticks;
            lock (generationLock) {
                if (generations.Count >= 128 && !generations.ContainsKey(window)) generations.Clear();
                long version;
                if (!generations.TryGetValue(window, out version)) generations[window] = version = ++generation;
                return String.Format(CultureInfo.InvariantCulture, "{0}:{1}:{2}:{3}", pid, thread, stamp, version);
            }
        }
    }

    static bool Content(ControlType t) {
        return t == ControlType.Text || t == ControlType.Document || t == ControlType.Hyperlink || t == ControlType.Edit
            || t == ControlType.ListItem || t == ControlType.DataItem || t == ControlType.TreeItem;
    }

    static string ControlText(AutomationElement node, AutomationElement.AutomationElementInformation data, int limit) {
        if (limit <= 0 || data.IsPassword || data.IsOffscreen) return null;
        if (data.ControlType == ControlType.Document || data.ControlType == ControlType.Edit) {
            try {
                object pattern;
                if (node.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) {
                    var range = ((TextPattern)pattern).DocumentRange;
                    if (range != null) {
                        var text = range.GetText(limit);
                        if (!String.IsNullOrWhiteSpace(text)) return text;
                    }
                }
            } catch (Exception) { /* Control may disappear or decline TextPattern. */ }
            try {
                object pattern;
                if (node.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
                    var value = ((ValuePattern)pattern).Current.Value;
                    if (!String.IsNullOrWhiteSpace(value)) return value.Length > limit ? value.Substring(0, limit) : value;
                }
            } catch (Exception) { /* Control may disappear or decline ValuePattern. */ }
        }
        return null;
    }

    static void ReadText(AutomationElement node, StringBuilder names, string ancestor, ref string last, int depth,
        Stopwatch clock, bool page = false, bool inDocument = false) {
        if (names.Length >= 2000 || depth > 128 || clock.ElapsedMilliseconds >= 400) return;
        var data = node.Cached;
        if (page && data.ControlType == ControlType.Document && data.IsOffscreen) return;
        var line = data.Name;
        bool inScope = !page || inDocument;
        if (inScope && Content(data.ControlType) && !data.IsOffscreen && !data.IsPassword) {
            var body = ControlText(node, data, 2000 - names.Length);
            if (!String.IsNullOrWhiteSpace(body)) {
                var clean = body.Replace("\r\n", "\n").Replace('\r', '\n').Trim();
                if (!String.IsNullOrEmpty(clean) && !ancestor.Contains(clean) && last != clean) {
                    names.Append(clean, 0, Math.Min(clean.Length, 2000 - names.Length));
                    names.Append('\n');
                    last = ancestor = clean;
                }
            } else if (!String.IsNullOrEmpty(line) && !ancestor.Contains(line) && last != line) {
                names.Append(line, 0, Math.Min(line.Length, 2000 - names.Length));
                names.Append('\n');
                last = ancestor = line;
            }
        }
        foreach (AutomationElement child in node.CachedChildren)
            ReadText(child, names, ancestor, ref last, depth + 1, clock, page, inDocument || data.ControlType == ControlType.Document);
    }

    static string Text(IntPtr window, bool page = false) {
        var clock = Stopwatch.StartNew();
        var cache = new CacheRequest { TreeScope = TreeScope.Subtree, TreeFilter = Automation.RawViewCondition };
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(AutomationElement.IsOffscreenProperty);
        cache.Add(AutomationElement.IsPasswordProperty);
        var root = AutomationElement.FromHandle(window);
        if (root == null) return null;
        var names = new StringBuilder();
        string last = null;
        ReadText(root.GetUpdatedCache(cache), names, "", ref last, 0, clock, page);
        if (names.Length == 0 && !page && clock.ElapsedMilliseconds < 350) {
            int visited = 0;
            EnumChildWindows(window, (child, _) => {
                if (names.Length >= 2000 || ++visited > 16 || clock.ElapsedMilliseconds >= 400) return false;
                if (!IsWindowVisible(child)) return true;
                try {
                    var el = AutomationElement.FromHandle(child);
                    if (el == null) return true;
                    var childCache = new CacheRequest { TreeScope = TreeScope.Element, TreeFilter = Automation.RawViewCondition };
                    childCache.Add(AutomationElement.NameProperty);
                    childCache.Add(AutomationElement.ControlTypeProperty);
                    childCache.Add(AutomationElement.IsOffscreenProperty);
                    childCache.Add(AutomationElement.IsPasswordProperty);
                    var cached = el.GetUpdatedCache(childCache);
                    var data = cached.Cached;
                    if (!Content(data.ControlType) || data.IsOffscreen || data.IsPassword) return true;
                    var body = ControlText(cached, data, 2000 - names.Length) ?? data.Name;
                    if (!String.IsNullOrWhiteSpace(body)) {
                        var clean = body.Replace("\r\n", "\n").Replace('\r', '\n').Trim();
                        if (!String.IsNullOrEmpty(clean) && last != clean) {
                            names.Append(clean, 0, Math.Min(clean.Length, 2000 - names.Length));
                            names.Append('\n');
                            last = clean;
                        }
                    }
                } catch (Exception) { /* Child control may disappear or decline UIA. */ }
                return true;
            }, IntPtr.Zero);
        }
        if (clock.ElapsedMilliseconds >= 500 || names.Length == 0) return null;
        return names.ToString(0, Math.Min(2000, names.Length));
    }

    static string Base64(string text) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(text)); }

    static string UserFailure(long sequence, string reason) {
        return String.Format(CultureInfo.InvariantCulture, "{{\"sequence\":{0},\"reason\":\"{1}\"}}", sequence, reason);
    }

    // Only the live foreground or its immediate handoff to Stage can select a user-requested window.
    static string ObserveUserWindow(long sequence, uint ownPid, bool page, bool image, long requestedAt) {
        IntPtr front = GetForegroundWindow(), window = front;
        string expected = null;
        long version;
        lock (generationLock) {
            // WinEvent is delivered asynchronously. Wait only for the observed foreground's event.
            var wait = Stopwatch.StartNew();
            while (front != IntPtr.Zero && front != lastFocus && front == GetForegroundWindow() && wait.ElapsedMilliseconds < 120)
                Monitor.Wait(generationLock, Math.Max(1, 120 - (int)wait.ElapsedMilliseconds));
            if (front != GetForegroundWindow()) return UserFailure(sequence, "window-changed");
            if (focusChangedAt > requestedAt + 16) return UserFailure(sequence, "window-changed");
            version = focusVersion;
            var kind = ClassifyFocus(front);
            if (kind == FocusKind.Taskbar || kind == FocusKind.Shell) return UserFailure(sequence, "shell-target");
            if (kind == FocusKind.Stage) {
                long age = Now() - handoffAt;
                if (front != lastFocus || handoffAt == 0 || lastExternalIdentity == null)
                    return UserFailure(sequence, "handoff-missing");
                if (age < 0 || age > 300000) {
                    ClearHandoff();
                    return UserFailure(sequence, "handoff-expired");
                }
                window = lastExternal;
                expected = lastExternalIdentity;
            }
            else if (kind == FocusKind.External && front != IntPtr.Zero && front != lastFocus) {
                // Sync live foreground when WinEvent hasn't observed a pre-existing foreground window yet.
                TrackFocus(front, 0);
                version = focusVersion;
            }
            else if (front != IntPtr.Zero && front != lastFocus) return UserFailure(sequence, "window-changed");
        }
        uint pid;
        Rect rect;
        if (!Eligible(window, ownPid, out pid, out rect, false)) return UserFailure(sequence, "window-ineligible");
        string identity = Identity(window, pid), title = Title(window);
        uint dpi = GetDpiForWindow(window);
        if (identity == null || (expected != null && identity != expected) || dpi == 0 || String.IsNullOrWhiteSpace(title))
            return UserFailure(sequence, "window-ineligible");
        Func<bool> current = () => {
            uint after;
            Rect bounds;
            if (front != GetForegroundWindow() || !Eligible(window, ownPid, out after, out bounds, false)
                || pid != after || identity != Identity(window, after) || !rect.Equals(bounds)
                || dpi != GetDpiForWindow(window)) return false;
            lock (generationLock) {
                return focusVersion == version && (expected == null || (lastFocus == front && lastExternalIdentity == expected));
            }
        };
        if (!current()) return UserFailure(sequence, "window-changed");
        string application;
        using (var process = Process.GetProcessById((int)pid)) application = process.ProcessName;
        long at = Now();
        string text = "";
        // An unresponsive UIA provider must not block screenshot fallback or start more UIA workers.
        if (userText == null || userText.IsCompleted) {
            userText = Task.Run(() => {
                try { return Text(window, page); }
                catch (Exception) { return null; }
            });
            if (userText.Wait(350)) {
                text = userText.Result ?? "";
                userText = null;
            }
        }
        if (!current()) return UserFailure(sequence, "window-changed");
        ulong handle = unchecked((ulong)window.ToInt64());
        bool imageTargetChanged = false;
        bool sampleImage = image && (!page || String.IsNullOrWhiteSpace(text));
        string frame = sampleImage
            ? ReadWindow(sequence, handle, pid, rect.Right - rect.Left, rect.Bottom - rect.Top, title, () => {
                if (current()) return true;
                imageTargetChanged = true;
                return false;
            }, true) : null;
        if (sampleImage && (imageTargetChanged || !current())) return UserFailure(sequence, "window-changed");
        return String.Format(CultureInfo.InvariantCulture,
            "{{\"sequence\":{0},\"targetHwnd\":\"{1}\",\"ownerPid\":{2},\"capturedAt\":{3},\"title\":\"{4}\",\"text\":\"{5}\",\"app\":\"{6}\",\"identity\":\"{7}\",\"geometry\":\"{8}:{9}:{10}\",\"frame\":{11},\"foreground\":{12}}}",
            sequence, handle, pid, at, Base64(title), Base64(text), Base64(application), identity, dpi, rect.Right - rect.Left,
            rect.Bottom - rect.Top, frame ?? "null", expected == null ? "true" : "false");
    }

    static string Observe(long sequence, ulong handle, uint ownPid, string operation, bool background, string expected) {
        var window = new IntPtr(unchecked((long)handle));
        uint pid;
        Rect rect;
        if (!Eligible(window, ownPid, out pid, out rect, !background) || (background && window == GetForegroundWindow())) return null;
        string identity = Identity(window, pid), title = Title(window);
        uint dpi = GetDpiForWindow(window);
        long at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (identity == null || (expected != "-" && expected != identity) || dpi == 0) return null;
        Func<bool> current = () => {
            uint after;
            Rect bounds;
            return Eligible(window, ownPid, out after, out bounds, !background) && (!background || window != GetForegroundWindow())
                && pid == after && identity == Identity(window, after) && rect.Equals(bounds) && dpi == GetDpiForWindow(window) && title == Title(window);
        };
        var geometry = String.Format(CultureInfo.InvariantCulture, "{0}:{1}:{2}", dpi, rect.Right - rect.Left, rect.Bottom - rect.Top);
        var origin = String.Format(CultureInfo.InvariantCulture, ",\"identity\":\"{0}\",\"geometry\":\"{1}\"}}", identity, geometry);
        if (operation == "capture") {
            var frame = ReadWindow(sequence, handle, pid, rect.Right - rect.Left, rect.Bottom - rect.Top, title, current);
            return frame == null ? null : frame.Substring(0, frame.Length - 1) + origin;
        }
        string text = operation == "uia" ? Text(window) : operation == "identity-text" ? (Text(window) ?? "") : "";
        if (text == null || !current()) return null;
        return String.Format(CultureInfo.InvariantCulture,
            "{{\"sequence\":{0},\"targetHwnd\":\"{1}\",\"ownerPid\":{2},\"capturedAt\":{3},\"title\":\"{4}\",\"text\":\"{5}\",\"foreground\":{6}{7}",
            sequence, handle, pid, at, Base64(title), Base64(text), window == GetForegroundWindow() ? "true" : "false", origin);
    }

    static string Title(IntPtr window) {
        var title = new StringBuilder(1024);
        GetWindowText(window, title, title.Capacity);
        return title.ToString();
    }

    static Bitmap Resize(Bitmap bitmap, int width, int height) {
        var result = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        using (var dc = Graphics.FromImage(result)) {
            dc.InterpolationMode = InterpolationMode.HighQualityBilinear;
            dc.DrawImage(bitmap, 0, 0, width, height);
        }
        return result;
    }

    static byte[] Grid(Bitmap bitmap) {
        using (var reduced = Resize(bitmap, GridWidth, GridHeight)) {
            var data = reduced.LockBits(new Rectangle(0, 0, GridWidth, GridHeight), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            var pixels = new byte[GridWidth * GridHeight * 3];
            try { Marshal.Copy(data.Scan0, pixels, 0, pixels.Length); }
            finally { reduced.UnlockBits(data); }
            return pixels;
        }
    }

    static byte[] Image(Bitmap frame, out int width, out int height) {
        double scale = Math.Min(1, Math.Min(1568.0 / frame.Width, 1200.0 / frame.Height));
        var jpeg = Array.Find(ImageCodecInfo.GetImageEncoders(), codec => codec.MimeType == "image/jpeg");
        width = Math.Max(1, (int)(frame.Width * scale)); height = Math.Max(1, (int)(frame.Height * scale));
        using (var image = Resize(frame, width, height))
        using (var data = new MemoryStream())
        using (var quality = new EncoderParameters(1)) {
            foreach (long level in new[] { 84L, 68L, 52L }) {
                data.SetLength(0);
                using (var parameter = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, level)) {
                    quality.Param[0] = parameter;
                    image.Save(data, jpeg, quality);
                    quality.Param[0] = null;
                }
                if (data.Length <= MaxImageBytes) return data.ToArray();
            }
            return null;
        }
    }

    static string Capture(long sequence, ulong handle, uint ownPid) {
        var window = new IntPtr(unchecked((long)handle));
        uint pid;
        Rect rect;
        if (!Eligible(window, ownPid, out pid, out rect)) return null;
        string title = Title(window);
        return ReadWindow(sequence, handle, pid, rect.Right - rect.Left, rect.Bottom - rect.Top, title, () => {
            uint checkedPid;
            Rect checkedRect;
            return Eligible(window, ownPid, out checkedPid, out checkedRect) && pid == checkedPid && rect.Equals(checkedRect) && title == Title(window);
        });
    }

    static bool Print(IntPtr window, Bitmap bitmap, uint flags, bool markUnpainted) {
        using (var dc = Graphics.FromImage(bitmap)) {
            if (markUnpainted) dc.Clear(Color.FromArgb(1, 1, 1));
            var hdc = dc.GetHdc();
            try { return PrintWindow(window, hdc, flags); }
            finally { dc.ReleaseHdc(hdc); }
        }
    }

    static bool UsableGrid(byte[] grid, bool explicitCapture) {
        if (grid == null) return false;
        if (!explicitCapture) return !Array.TrueForAll(grid, value => value < 12);
        // Ignore non-client border pixels and keep a title bar from passing as painted content.
        int lit = 0, unpainted = 0, samples = 0;
        for (int y = 6; y < GridHeight - 3; y++) {
            for (int x = 3; x < GridWidth - 3; x++) {
                int p = (y * GridWidth + x) * 3;
                byte b = grid[p], g = grid[p + 1], r = grid[p + 2];
                if (b >= 12 || g >= 12 || r >= 12) lit++;
                if (b == 1 && g == 1 && r == 1) unpainted++;
                samples++;
            }
        }
        return lit * 100 >= samples && unpainted * 16 < samples;
    }

    static string ReadWindow(long sequence, ulong handle, uint pid, int width, int height, string title, Func<bool> stillCurrent,
        bool freeze = false) {
        if (width < 32 || height < 32 || (long)width * height > 9500000 || !stillCurrent()) return null;
        var window = new IntPtr(unchecked((long)handle));
        var clock = Stopwatch.StartNew();
        using (var bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb)) {
            // shortcut: apps that do not render into PrintWindow produce no evidence; evaluate WGC for those apps.
            bool rendered = Print(window, bitmap, 2, freeze);
            long capturedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), captureMs = clock.ElapsedMilliseconds;
            if (!stillCurrent()) return null;
            byte[] grid = rendered ? Grid(bitmap) : null;
            bool usable = UsableGrid(grid, freeze);
            if (freeze && !usable) {
                if (!stillCurrent() || !Print(window, bitmap, 0, true)) return null;
                capturedAt = Now();
                captureMs = clock.ElapsedMilliseconds;
                if (!stillCurrent()) return null;
                grid = Grid(bitmap);
                usable = UsableGrid(grid, true);
            }
            long gridMs = clock.ElapsedMilliseconds - captureMs;
            if (!usable) return null;
            int fw, fh;
            var image = Image(bitmap, out fw, out fh);
            if (image == null || (!freeze && !stillCurrent())) return null;
            string gridField = freeze ? "" : "\"grid\":\"" + Convert.ToBase64String(grid) + "\",";
            return String.Format(CultureInfo.InvariantCulture,
                "{{\"sequence\":{0},\"targetHwnd\":\"{1}\",\"ownerPid\":{2},\"capturedAt\":{3},\"width\":{4},\"height\":{5},{6}\"jpeg\":\"{7}\",\"captureMs\":{8},\"gridMs\":{9},\"encodeMs\":{10},\"title\":\"{11}\"}}",
                sequence, handle, pid, capturedAt, fw, fh, gridField, Convert.ToBase64String(image), captureMs, gridMs,
                clock.ElapsedMilliseconds - captureMs - gridMs, Convert.ToBase64String(Encoding.UTF8.GetBytes(title)));
        }
    }

    public static void Run(uint ownPid) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        TrackLifetimes(ownPid);
        Console.WriteLine("ready");
        string line;
        while ((line = Console.ReadLine()) != null) {
            var fields = line.Split(' ');
            long sequence;
            ulong handle;
            if (!Int64.TryParse(fields[0], out sequence) || fields.Length < 2 || !UInt64.TryParse(fields[1], out handle)) continue;
            string frame = null;
            try {
                long requestedAt;
                if (handle == 0 && fields.Length == 5 && (fields[2] == "window" || fields[2] == "page")
                    && Int64.TryParse(fields[4], out requestedAt) && requestedAt > 0)
                    frame = ObserveUserWindow(sequence, ownPid, fields[2] == "page", fields[3] == "image", requestedAt);
                else if (fields.Length == 2) frame = Capture(sequence, handle, ownPid);
                else if (fields.Length == 5 && (fields[2] == "capture" || fields[2] == "uia" || fields[2] == "identity" || fields[2] == "identity-text"))
                    frame = Observe(sequence, handle, ownPid, fields[2], fields[3] == "background", fields[4]);
            } catch (Exception) {
                if (handle == 0) frame = UserFailure(sequence, "window-sampling-failed");
            }
            Console.WriteLine(frame ?? String.Format(CultureInfo.InvariantCulture, "{{\"sequence\":{0}}}", sequence));
        }
    }
}
