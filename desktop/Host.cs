using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace AutoPublisher
{
    internal static class Program
    {
        internal static readonly string LogPath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "AutoPublisher", "error.log");

        internal static string BaseDir { get { return AppDomain.CurrentDomain.BaseDirectory; } }
        internal static string DataDir { get { return Path.Combine(BaseDir, "data"); } }

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool PostMessage(IntPtr hWnd, int msg, IntPtr w, IntPtr l);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
        [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        /* 已经有实例在跑时，只把它叫到前面，不再开第二份（灵动岛点击联动、托盘重复点都会走到这里） */
        internal const int WM_SHOWME = 0x8001;
        internal static bool ActivateExisting()
        {
            try
            {
                // 不能只按标题找：资源管理器打开 D:\自动发布器 时，其 TabProxyWindow
                // 标题也叫“自动发布器”。必须同时确认窗口属于本程序进程。
                IntPtr found = IntPtr.Zero;
                EnumWindows((h, l) =>
                {
                    StringBuilder sb = new StringBuilder(256);
                    GetWindowText(h, sb, 256);
                    if (sb.ToString() != "自动发布器") return true;
                    uint pid;
                    GetWindowThreadProcessId(h, out pid);
                    try
                    {
                        Process p = Process.GetProcessById((int)pid);
                        if (string.Equals(p.ProcessName, "AutoPublisher", StringComparison.OrdinalIgnoreCase))
                        {
                            found = h;
                            return false;
                        }
                    }
                    catch { }
                    return true;
                }, IntPtr.Zero);
                if (found == IntPtr.Zero) return false;
                PostMessage(found, WM_SHOWME, IntPtr.Zero, IntPtr.Zero);
                return true;
            }
            catch { return false; }
        }

        internal static void Log(string text)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(LogPath));
                File.AppendAllText(LogPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + text + Environment.NewLine, Encoding.UTF8);
            }
            catch { }
        }

        [STAThread]
        private static void Main()
        {
            AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e)
            {
                Log("UNHANDLED: " + (e.ExceptionObject == null ? "null" : e.ExceptionObject.ToString()));
            };
            Application.ThreadException += delegate(object s, System.Threading.ThreadExceptionEventArgs e)
            {
                Log("THREAD: " + (e.Exception == null ? "null" : e.Exception.ToString()));
            };
            if (ActivateExisting()) return;
            try
            {
                Directory.CreateDirectory(DataDir);
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm());
            }
            catch (Exception ex)
            {
                Log("MAIN: " + ex.ToString());
                MessageBox.Show("启动失败：\n\n" + ex.Message, "自动发布器", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }

    public class MainForm : Form
    {
        private WebView2 web;
        private NotifyIcon tray;
        private Timer tick;
        private readonly string assetsDir;
        private readonly string iconPath;
        private int intervalMinutes = 5;
        private DateTime nextDue = DateTime.MaxValue;

        private const int WM_NCHITTEST = 0x0084;
        private const int HTCLIENT = 1, HTLEFT = 10, HTRIGHT = 11, HTTOP = 12, HTTOPLEFT = 13,
            HTTOPRIGHT = 14, HTBOTTOM = 15, HTBOTTOMLEFT = 16, HTBOTTOMRIGHT = 17, HTCAPTION = 2;
        private const int WM_NCLBUTTONDOWN = 0x00A1;

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool ReleaseCapture();
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        /* 全局热键：F1 = 一键发布、F2 = 一键检测（窗口在后台或托盘里也有效） */
        private const int WM_HOTKEY = 0x0312;
        private const int HOTKEY_ID = 0x9A12;
        private const int HOTKEY_ID_DETECT = 0x9A13;
        private const int VK_F1 = 0x70;
        private const int VK_F2 = 0x71;
        private const uint MOD_NOREPEAT = 0x4000;
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool UnregisterHotKey(IntPtr hWnd, int id);
        private bool hotkeyOn;
        private string hotkeyName = "";
        private bool hkDetectOn;
        private string hkDetectName = "";

        public MainForm()
        {
            assetsDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
            iconPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "icon.ico");

            FormBorderStyle = FormBorderStyle.None;
            Text = "自动发布器";
            ClientSize = new Size(1180, 780);
            MinimumSize = new Size(940, 620);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(14, 18, 26);
            AutoScaleMode = AutoScaleMode.None;
            try { if (File.Exists(iconPath)) Icon = new Icon(iconPath); } catch { }

            web = new WebView2();
            web.Dock = DockStyle.Fill;
            Controls.Add(web);
            Load += OnLoaded;

            BuildTray();

            tick = new Timer();
            tick.Interval = 20000;
            tick.Tick += OnTickTimer;
        }

        private void BuildTray()
        {
            Icon ico = SystemIcons.Application;
            try { if (File.Exists(iconPath)) ico = new Icon(iconPath); } catch { }
            tray = new NotifyIcon();
            tray.Icon = ico;
            tray.Text = "自动发布器";
            var menu = new ContextMenuStrip();
            menu.Items.Add("显示主界面", null, delegate { ShowFromTray(); });
            menu.Items.Add("立即检查全部", null, delegate { RunTick(true); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出", null, delegate { QuitApp(); });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { ShowFromTray(); };
            tray.Visible = true;
        }

        /* 无边框窗口自己处理边缘拖拽缩放 */
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == Program.WM_SHOWME) { ShowFromTray(); return; }
            if (m.Msg == WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_ID)
            {
                PublishNow();
                return;
            }
            if (m.Msg == WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_ID_DETECT)
            {
                DetectNow();
                return;
            }
            if (m.Msg == WM_NCHITTEST)
            {
                base.WndProc(ref m);
                if ((int)m.Result == HTCLIENT && WindowState == FormWindowState.Normal)
                {
                    int lp = m.LParam.ToInt32();
                    Point p = PointToClient(new Point(lp & 0xFFFF, (lp >> 16) & 0xFFFF));
                    int b = 6;
                    bool l = p.X <= b, r = p.X >= ClientSize.Width - b;
                    bool t = p.Y <= b, bo = p.Y >= ClientSize.Height - b;
                    if (t && l) m.Result = (IntPtr)HTTOPLEFT;
                    else if (t && r) m.Result = (IntPtr)HTTOPRIGHT;
                    else if (bo && l) m.Result = (IntPtr)HTBOTTOMLEFT;
                    else if (bo && r) m.Result = (IntPtr)HTBOTTOMRIGHT;
                    else if (l) m.Result = (IntPtr)HTLEFT;
                    else if (r) m.Result = (IntPtr)HTRIGHT;
                    else if (t) m.Result = (IntPtr)HTTOP;
                    else if (bo) m.Result = (IntPtr)HTBOTTOM;
                }
                return;
            }
            base.WndProc(ref m);
        }

        private void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string msg;
            try { msg = e.TryGetWebMessageAsString(); }
            catch { return; }
            if (msg == null) return;
            if (msg == "drag")
            {
                ReleaseCapture();
                SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
            }
            else if (msg == "min") { MinimizeToTray(); }
            else if (msg == "max") { ToggleMaximize(); }
            else if (msg == "close") { QuitApp(); }
        }

        private void ToggleMaximize()
        {
            if (WindowState == FormWindowState.Maximized) WindowState = FormWindowState.Normal;
            else { MaximizedBounds = Screen.FromControl(this).WorkingArea; WindowState = FormWindowState.Maximized; }
        }

        private async void OnLoaded(object sender, EventArgs e)
        {
            try
            {
                string dataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "AutoPublisher", "WebView2");
                Directory.CreateDirectory(dataDir);

                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, dataDir);
                await web.EnsureCoreWebView2Async(env);

                CoreWebView2 core = web.CoreWebView2;
                core.Settings.AreDevToolsEnabled = true;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.IsPasswordAutosaveEnabled = false;
                core.Settings.IsGeneralAutofillEnabled = false;
                core.Settings.IsSwipeNavigationEnabled = false;

                core.NewWindowRequested += delegate(object s2, CoreWebView2NewWindowRequestedEventArgs e2)
                {
                    e2.Handled = true;
                    try { Process.Start(e2.Uri); } catch { }
                };
                core.WebMessageReceived += OnWebMessage;
                core.AddHostObjectToScript("pub", new Bridge(this));

                if (!Directory.Exists(assetsDir))
                {
                    MessageBox.Show(this, "缺少 app 资源目录：" + assetsDir, "自动发布器", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return;
                }
                core.SetVirtualHostNameToFolderMapping("autopub.app", assetsDir, CoreWebView2HostResourceAccessKind.Allow);
                core.NavigationCompleted += delegate(object s3, CoreWebView2NavigationCompletedEventArgs e3)
                {
                    if (e3.IsSuccess)
                    {
                        Execute("window.onReady && window.onReady()");
                        tick.Start();
                        Execute("window.onHotkeyReady && window.onHotkeyReady(" + (hotkeyOn ? "true" : "false") + ",\"" + hotkeyName + "\")");
                        Execute("window.onDetectHotkeyReady && window.onDetectHotkeyReady(" + (hkDetectOn ? "true" : "false") + ",\"" + hkDetectName + "\")");
                    }
                };
                // 裸功能键常被别的程序独占，按组合逐个试，用第一个能注册上的
                // F1 = 一键发布
                string[] hkNames = { "F1", "Ctrl+F1", "Alt+F1", "Ctrl+Alt+F1" };
                uint[] hkMods = { 0u, 0x0002u, 0x0003u, 0x0006u };
                hotkeyOn = false;
                for (int hi = 0; hi < hkNames.Length; hi++)
                {
                    bool ok = false;
                    try { ok = RegisterHotKey(Handle, HOTKEY_ID, hkMods[hi] | MOD_NOREPEAT, VK_F1); } catch { }
                    if (ok) { hotkeyOn = true; hotkeyName = hkNames[hi]; break; }
                }
                // F2 = 一键检测（同样按组合降级）
                string[] hdNames = { "F2", "Ctrl+F2", "Alt+F2", "Ctrl+Alt+F2" };
                hkDetectOn = false;
                for (int hi = 0; hi < hdNames.Length; hi++)
                {
                    bool ok = false;
                    try { ok = RegisterHotKey(Handle, HOTKEY_ID_DETECT, hkMods[hi] | MOD_NOREPEAT, VK_F2); } catch { }
                    if (ok) { hkDetectOn = true; hkDetectName = hdNames[hi]; break; }
                }
                core.Navigate("https://autopub.app/index.html");
            }
            catch (Exception ex)
            {
                MessageBox.Show(this,
                    "无法启动内置浏览器内核（WebView2）。\n\n" + ex.Message +
                    "\n\n请确认系统已安装 Microsoft Edge WebView2 Runtime。",
                    "自动发布器", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        internal void Execute(string js)
        {
            try
            {
                if (web.CoreWebView2 != null) web.CoreWebView2.ExecuteScriptAsync(js);
            }
            catch { }
        }

        // 从后台线程把一行输出送回页面（必须切回 UI 线程）
        internal void PushJson(string js)
        {
            try
            {
                if (web == null || !web.IsHandleCreated) return;
                web.BeginInvoke((Action)delegate { Execute(js); });
            }
            catch { }
        }

        private void OnTickTimer(object sender, EventArgs e)
        {
            if (intervalMinutes <= 0) return;
            if (DateTime.Now >= nextDue) RunTick(false);
            else SendNextInfo();
        }

        internal void SetInterval(int minutes)
        {
            intervalMinutes = minutes < 1 ? 1 : minutes;
            nextDue = DateTime.Now.AddMinutes(intervalMinutes);
            SendNextInfo();
        }

        /* 把「距离下次检查还有多久」同步给页面，让倒计时跟真实排期走 */
        internal void SendNextInfo()
        {
            if (intervalMinutes <= 0) return;
            double left = (nextDue - DateTime.Now).TotalMinutes;
            if (left < 0) left = 0;
            Execute("window.onTickInfo && window.onTickInfo(" +
                left.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture) + ")");
        }

        internal void RunTick(bool forced)
        {
            /* 定时那一轮：从上一个排期点往后加一个间隔，跳过已经错过的点；
               手动「立即检查全部 / 一键发布」不重排，倒计时继续按原定时刻走 */
            if (intervalMinutes > 0 && !forced)
            {
                nextDue = nextDue.AddMinutes(intervalMinutes);
                DateTime now = DateTime.Now;
                for (int guard = 0; nextDue <= now && guard < 100000; guard++)
                    nextDue = nextDue.AddMinutes(intervalMinutes);
            }
            SendNextInfo();
            Execute("window.onTick && window.onTick(" + (forced ? "true" : "false") + ")");
        }

        internal void ShowFromTray()
        {
            ShowInTaskbar = true;
            Show();
            WindowState = FormWindowState.Normal;
            Activate();
        }

        /* F1 被按下（不管当前前台是谁）：通知页面立刻一键发布 */
        private void PublishNow()
        {
            Execute("window.doPublish && window.doPublish()");
        }

        /* F2 被按下：通知页面立刻一键检测 */
        private void DetectNow()
        {
            Execute("window.doDetect && window.doDetect()");
        }

        internal void MinimizeToTray()
        {            Hide();
            ShowInTaskbar = false;
            try
            {
                tray.BalloonTipTitle = "自动发布器";
                tray.BalloonTipText = "已缩到托盘，后台继续按间隔检查。";
                tray.ShowBalloonTip(2500);
            }
            catch { }
        }

        internal void Notify(string title, string text)
        {
            try
            {
                tray.BalloonTipTitle = string.IsNullOrEmpty(title) ? "自动发布器" : title;
                tray.BalloonTipText = text;
                tray.ShowBalloonTip(4000);
            }
            catch { }
        }

        internal void SetTitle(string t)
        {
            Text = string.IsNullOrEmpty(t) ? "自动发布器" : t;
            try { tray.Text = Text.Length > 63 ? Text.Substring(0, 63) : Text; } catch { }
        }

        internal void QuitApp()
        {
            try { if (hotkeyOn) { UnregisterHotKey(Handle, HOTKEY_ID); hotkeyOn = false; } } catch { }
            try { if (hkDetectOn) { UnregisterHotKey(Handle, HOTKEY_ID_DETECT); hkDetectOn = false; } } catch { }
            try { tick.Stop(); } catch { }
            try { tray.Visible = false; tray.Dispose(); } catch { }
            Application.Exit();
        }

        internal void ToggleAutoStart(bool on)
        {
            try
            {
                string key = @"Software\Microsoft\Windows\CurrentVersion\Run";
                using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(key, true))
                {
                    if (k == null) return;
                    if (on) k.SetValue("AutoPublisher", "\"" + Application.ExecutablePath + "\"");
                    else k.DeleteValue("AutoPublisher", false);
                }
            }
            catch (Exception ex) { Program.Log("AutoStart: " + ex.Message); }
        }

        internal bool GetAutoStart()
        {
            try
            {
                using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", false))
                {
                    if (k == null) return false;
                    return k.GetValue("AutoPublisher") != null;
                }
            }
            catch { return false; }
        }
    }

    /* 页面 <-> 宿主 的桥：读写文件、跑命令、发 HTTP、托盘通知 */
    [System.Runtime.InteropServices.ComVisible(true)]
    [System.Runtime.InteropServices.ClassInterface(System.Runtime.InteropServices.ClassInterfaceType.AutoDual)]
    public class Bridge
    {
        private readonly MainForm form;
        public Bridge(MainForm f) { form = f; }

        private static string Esc(string s)
        {
            if (s == null) return "";
            var sb = new StringBuilder(s.Length + 16);
            foreach (char c in s)
            {
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        public string BaseDir() { return Program.BaseDir; }
        public string DataDir() { return Program.DataDir; }

        public string ReadText(string path)
        {
            try { return File.Exists(path) ? File.ReadAllText(path, Encoding.UTF8) : ""; }
            catch (Exception ex) { Program.Log("ReadText " + path + ": " + ex.Message); return ""; }
        }

        public bool WriteText(string path, string text)
        {
            try
            {
                string dir = Path.GetDirectoryName(path);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                File.WriteAllText(path, text ?? "", new UTF8Encoding(false));
                return true;
            }
            catch (Exception ex) { Program.Log("WriteText " + path + ": " + ex.Message); return false; }
        }

        public bool Exists(string path)
        {
            try { return File.Exists(path) || Directory.Exists(path); } catch { return false; }
        }

        public bool IsDir(string path)
        {
            try { return Directory.Exists(path); } catch { return false; }
        }

        /* 自动检测：扫指定根目录（每行一个，可写 path|最大深度），找出带 .git 的仓库 */
        private static readonly HashSet<string> ScanSkip = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "node_modules", "bin", "obj", "dist", "build", "packages", "AppData", "Application Data",
            "Windows", "Program Files", "Program Files (x86)", "ProgramData", "$Recycle.Bin",
            "System Volume Information", "__pycache__", "venv", ".venv", "site-packages", "target",
            "Temp", "tmp", "Recovery", "PerfLogs", ".gradle", ".next", ".nuxt", ".cache", ".idea",
            ".vscode", "Microsoft", "Packages", "Local Settings", "Cookies", "NetHood", "PrintHood",
            "Recent", "SendTo", "Templates", "开始菜单", "「开始」菜单"
        };

        public string ScanRepos(string roots, int maxDepth)
        {
            try { return ScanCore(roots, maxDepth); }
            catch (Exception ex) { Program.Log("ScanRepos: " + ex.Message); return "{\"dirs\":0,\"repos\":[]}"; }
        }

        private volatile bool scanDone = true;
        private volatile bool scanRunning = false;
        private string scanJson = "{\"dirs\":0,\"ms\":0,\"repos\":[]}";

        /* 后台线程扫描，界面不卡；前端每 250ms 轮询 ScanState */
        public bool ScanStart(string roots, int maxDepth)
        {
            if (scanRunning) return false;
            scanRunning = true;
            scanDone = false;
            System.Threading.ThreadPool.QueueUserWorkItem(delegate
            {
                string json = "{\"dirs\":0,\"ms\":0,\"repos\":[]}";
                try { json = ScanCore(roots, maxDepth); }
                catch (Exception ex) { Program.Log("ScanStart: " + ex.Message); }
                scanJson = json;
                scanDone = true;
                scanRunning = false;
            });
            return true;
        }

        public string ScanState()
        {
            return "{\"done\":" + (scanDone ? "true" : "false") + ",\"data\":" + scanJson + "}";
        }

        private static string ScanCore(string roots, int maxDepth)
        {
            var repos = new List<string>();
            var apps = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            int visited = 0;
            var sw = Stopwatch.StartNew();
            int depth0 = maxDepth < 1 ? 4 : maxDepth;
            if (!string.IsNullOrEmpty(roots))
            {
                foreach (string raw in roots.Split('\n'))
                {
                    string line = raw.Trim().Trim('\r');
                    if (line.Length == 0) continue;
                    int depth = depth0;
                    int bar = line.LastIndexOf('|');
                    if (bar > 2)
                    {
                        int tmp;
                        if (int.TryParse(line.Substring(bar + 1).Trim(), out tmp)) { depth = tmp; line = line.Substring(0, bar).Trim(); }
                    }
                    line = Environment.ExpandEnvironmentVariables(line);
                    if (!Directory.Exists(line)) continue;
                    try { line = Path.GetFullPath(line); } catch { continue; }
                    WalkRepos(line, 0, depth, repos, apps, seen, ref visited, sw);
                    if (sw.ElapsedMilliseconds > 12000 || visited > 60000) break;
                }
            }

            var sb = new StringBuilder();
            sb.Append("{\"dirs\":").Append(visited).Append(",\"ms\":").Append(sw.ElapsedMilliseconds).Append(",\"repos\":[");
            for (int i = 0; i < repos.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append("\"").Append(Esc(repos[i])).Append("\"");
            }
            sb.Append("],\"apps\":[");
            for (int i = 0; i < apps.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append("\"").Append(Esc(apps[i])).Append("\"");
            }
            sb.Append("]}");
            return sb.ToString();
        }

        /* 像「自写 App 的源码」但不是 git 仓库的目录：有 build.ps1 / .csproj / .sln */
        private static bool LooksLikeAppSource(string dir)
        {
            try
            {
                if (File.Exists(Path.Combine(dir, "build.ps1"))) return true;
                if (Directory.GetFiles(dir, "*.csproj").Length > 0) return true;
                if (Directory.GetFiles(dir, "*.sln").Length > 0) return true;
                // AI 写的小工具常常没 build.ps1，只把 C# 放在根目录或 src\ 下
                if (Directory.GetFiles(dir, "*.cs").Length > 0) return true;
                string srcDir = Path.Combine(dir, "src");
                if (Directory.Exists(srcDir) && Directory.GetFiles(srcDir, "*.cs").Length > 0) return true;
            }
            catch { }
            return false;
        }

        private static void WalkRepos(string dir, int depth, int maxDepth, List<string> repos, List<string> apps,
                                      HashSet<string> seen, ref int visited, Stopwatch sw)
        {
            if (visited > 60000 || sw.ElapsedMilliseconds > 12000) return;
            visited++;
            string full;
            try { full = Path.GetFullPath(dir).TrimEnd('\\'); }
            catch { return; }
            try
            {
                if (Directory.Exists(Path.Combine(dir, ".git")))
                {
                    if (seen.Add(full)) repos.Add(full);
                    return;
                }
            }
            catch { }

            // 没有 .git、但一看就是自写 App 的源码目录 —— 记下来，交给界面去自动建仓库
            if (LooksLikeAppSource(dir))
            {
                if (seen.Add(full)) apps.Add(full);
                return;
            }

            if (depth >= maxDepth) return;
            string[] subs;
            try { subs = Directory.GetDirectories(dir); }
            catch { return; }
            foreach (string sub in subs)
            {
                if (visited > 60000 || sw.ElapsedMilliseconds > 12000) return;
                string nm = Path.GetFileName(sub);
                if (string.IsNullOrEmpty(nm) || nm.StartsWith(".") || ScanSkip.Contains(nm)) continue;
                try
                {
                    if ((new DirectoryInfo(sub).Attributes & FileAttributes.ReparsePoint) != 0) continue;
                }
                catch { continue; }
                WalkRepos(sub, depth + 1, maxDepth, repos, apps, seen, ref visited, sw);
            }
        }

        public double FileTime(string path)
        {
            try
            {
                if (!File.Exists(path)) return 0;
                return File.GetLastWriteTimeUtc(path).Subtract(new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
            }
            catch { return 0; }
        }

        // 把引擎的一行输出立刻推给页面（页面里做实时打字效果），不等进程结束
        private void PushLine(string tag, string line)
        {
            if (string.IsNullOrEmpty(tag)) return;
            try
            {
                string js = "window.onEngineLine && window.onEngineLine(" + JStr(tag) + "," + JStr(line) + ")";
                if (form != null) form.PushJson(js);
            }
            catch { }
        }

        private static string JStr(string s)
        {
            return "\"" + Esc(s == null ? "" : s) + "\"";
        }

        public string Run(string exe, string args, string workDir, int timeoutSec, string tag)
        {
            var sb = new StringBuilder();
            int streamed = 0;
            int code = -1;
            try
            {
                var psi = new ProcessStartInfo(exe, args ?? "");
                psi.WorkingDirectory = string.IsNullOrEmpty(workDir) ? Program.BaseDir : workDir;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.StandardOutputEncoding = Encoding.UTF8;
                psi.StandardErrorEncoding = Encoding.UTF8;
                using (var p = new Process())
                {
                    p.StartInfo = psi;
                    p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (e.Data == null) return;
                        sb.AppendLine(e.Data);
                        System.Threading.Interlocked.Increment(ref streamed);
                        PushLine(tag, e.Data);
                    };
                    p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (e.Data == null) return;
                        sb.AppendLine(e.Data);
                        System.Threading.Interlocked.Increment(ref streamed);
                        PushLine(tag, e.Data);
                    };
                    p.Start();
                    p.BeginOutputReadLine();
                    p.BeginErrorReadLine();
                    int ms = (timeoutSec <= 0 ? 300 : timeoutSec) * 1000;
                    if (!p.WaitForExit(ms))
                    {
                        try { p.Kill(); } catch { }
                        sb.AppendLine("[超时] 命令超过 " + (ms / 1000) + " 秒被终止");
                        code = -2;
                    }
                    else
                    {
                        p.WaitForExit();
                        code = p.ExitCode;
                    }
                }
            }
            catch (Exception ex)
            {
                sb.AppendLine("[异常] " + ex.Message);
            }
            return "{\"code\":" + code + ",\"streamed\":" + streamed + ",\"out\":\"" + Esc(sb.ToString()) + "\"}";
        }

        public string Http(string method, string url, string headerLines, string body, string uploadPath, string contentType)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = string.IsNullOrEmpty(method) ? "GET" : method;
                req.UserAgent = "AutoPublisher/1.0";
                req.Timeout = 60000;
                req.ReadWriteTimeout = 180000;
                req.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;

                if (!string.IsNullOrEmpty(headerLines))
                {
                    foreach (string raw in headerLines.Split('\n'))
                    {
                        string line = raw.Trim();
                        if (line.Length == 0) continue;
                        int i = line.IndexOf(':');
                        if (i <= 0) continue;
                        string k = line.Substring(0, i).Trim();
                        string v = line.Substring(i + 1).Trim();
                        if (k.Equals("User-Agent", StringComparison.OrdinalIgnoreCase)) req.UserAgent = v;
                        else if (k.Equals("Accept", StringComparison.OrdinalIgnoreCase)) req.Accept = v;
                        else if (k.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)) req.ContentType = v;
                        else req.Headers[k] = v;
                    }
                }

                if (!string.IsNullOrEmpty(uploadPath) && File.Exists(uploadPath))
                {
                    req.ContentType = string.IsNullOrEmpty(contentType) ? "application/octet-stream" : contentType;
                    var bytes = File.ReadAllBytes(uploadPath);
                    req.ContentLength = bytes.Length;
                    using (var rs = req.GetRequestStream()) rs.Write(bytes, 0, bytes.Length);
                }
                else if (!string.IsNullOrEmpty(body))
                {
                    if (string.IsNullOrEmpty(req.ContentType))
                        req.ContentType = string.IsNullOrEmpty(contentType) ? "application/json" : contentType;
                    var bytes = Encoding.UTF8.GetBytes(body);
                    req.ContentLength = bytes.Length;
                    using (var rs = req.GetRequestStream()) rs.Write(bytes, 0, bytes.Length);
                }

                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    return "{\"code\":" + (int)resp.StatusCode + ",\"out\":\"" + Esc(sr.ReadToEnd()) + "\"}";
                }
            }
            catch (WebException wex)
            {
                string text = wex.Message;
                int code = 0;
                var r = wex.Response as HttpWebResponse;
                if (r != null)
                {
                    code = (int)r.StatusCode;
                    try
                    {
                        using (var sr = new StreamReader(r.GetResponseStream(), Encoding.UTF8)) text = sr.ReadToEnd();
                    }
                    catch { }
                }
                return "{\"code\":" + code + ",\"out\":\"" + Esc(text) + "\"}";
            }
            catch (Exception ex)
            {
                return "{\"code\":0,\"out\":\"" + Esc(ex.Message) + "\"}";
            }
        }

        /* 从本机 git 凭据管理器取 GitHub token，不落盘、不写配置 */
        public string Token()
        {
            try
            {
                var psi = new ProcessStartInfo("git", "credential fill");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardInput = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.StandardOutputEncoding = Encoding.UTF8;
                using (var p = new Process())
                {
                    p.StartInfo = psi;
                    p.Start();
                    p.StandardInput.Write("protocol=https\nhost=github.com\n\n");
                    p.StandardInput.Close();
                    string outp = p.StandardOutput.ReadToEnd();
                    p.WaitForExit(8000);
                    foreach (string line in outp.Split('\n'))
                    {
                        string t = line.Trim();
                        if (t.StartsWith("password=")) return t.Substring(9);
                    }
                }
            }
            catch (Exception ex) { Program.Log("Token: " + ex.Message); }
            return "";
        }

        public void Notify(string title, string text) { form.Notify(title, text); }
        public void SetInterval(int minutes) { form.SetInterval(minutes); }
        public void ImmediateTick() { form.RunTick(true); }
        public void MinimizeToTray() { form.MinimizeToTray(); }
        public void ShowWindow() { form.ShowFromTray(); }
        public void SetTitle(string t) { form.SetTitle(t); }
        public void Quit() { form.QuitApp(); }

        public void SetAutoStart(bool on) { form.ToggleAutoStart(on); }
        public bool GetAutoStart() { return form.GetAutoStart(); }

        public void OpenPath(string path)
        {
            try { if (Directory.Exists(path)) Process.Start("explorer.exe", "\"" + path + "\""); }
            catch (Exception ex) { Program.Log("OpenPath: " + ex.Message); }
        }

        public void OpenUrl(string url)
        {
            try { if (!string.IsNullOrEmpty(url)) Process.Start(url); }
            catch (Exception ex) { Program.Log("OpenUrl: " + ex.Message); }
        }

        public string PickFolder(string start)
        {
            try
            {
                using (var dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "选择项目文件夹";
                    if (!string.IsNullOrEmpty(start) && Directory.Exists(start)) dlg.SelectedPath = start;
                    return dlg.ShowDialog(form) == DialogResult.OK ? dlg.SelectedPath : "";
                }
            }
            catch { return ""; }
        }

        public string PickFile(string start, string filter)
        {
            try
            {
                using (var dlg = new OpenFileDialog())
                {
                    dlg.Filter = string.IsNullOrEmpty(filter) ? "所有文件|*.*" : filter;
                    if (!string.IsNullOrEmpty(start) && Directory.Exists(start)) dlg.InitialDirectory = start;
                    return dlg.ShowDialog(form) == DialogResult.OK ? dlg.FileName : "";
                }
            }
            catch { return ""; }
        }
    }
}
