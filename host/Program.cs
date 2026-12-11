using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Chesso
{
    internal static class NativeMethods
    {
        public const int DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 = 19;
        public const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

        [DllImport("dwmapi.dll")]
        public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        public static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool SetInformationJobObject(
            IntPtr hJob,
            int infoType,
            IntPtr lpJobObjectInfo,
            uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr hObject);

        public const int JobObjectExtendedLimitInformation = 9;
        public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }
    }

    internal sealed class ChildProcessJob : IDisposable
    {
        private IntPtr handle;

        public ChildProcessJob()
        {
            this.handle = NativeMethods.CreateJobObject(IntPtr.Zero, null);
            if (this.handle == IntPtr.Zero) return;

            var info = new NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = NativeMethods.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            int length = Marshal.SizeOf(typeof(NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                NativeMethods.SetInformationJobObject(
                    this.handle,
                    NativeMethods.JobObjectExtendedLimitInformation,
                    ptr,
                    (uint)length);
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
        }

        public void AddProcess(Process proc)
        {
            if (this.handle != IntPtr.Zero && proc != null && !proc.HasExited)
            {
                try
                {
                    NativeMethods.AssignProcessToJobObject(this.handle, proc.Handle);
                }
                catch
                {
                    // Non-fatal if OS already restricts nested jobs
                }
            }
        }

        public void Dispose()
        {
            if (this.handle != IntPtr.Zero)
            {
                NativeMethods.CloseHandle(this.handle);
                this.handle = IntPtr.Zero;
            }
        }
    }

    internal sealed class StockfishProcess : IDisposable
    {
        private readonly string exePath;
        private readonly Action<string> onOutputLine;
        private readonly Action<string> onError;
        private readonly ChildProcessJob job;
        private readonly object writeLock = new object();

        private Process process;
        private StreamWriter stdinWriter;
        private bool disposed;

        public StockfishProcess(string exePath, Action<string> onOutputLine, Action<string> onError)
        {
            this.exePath = exePath;
            this.onOutputLine = onOutputLine;
            this.onError = onError;
            this.job = new ChildProcessJob();
        }

        public void EnsureStarted()
        {
            lock (this.writeLock)
            {
                if (this.disposed) return;
                if (this.process != null && !this.process.HasExited) return;

                if (!File.Exists(this.exePath))
                {
                    this.onError("Stockfish binary not found at: " + this.exePath);
                    return;
                }

                var psi = new ProcessStartInfo
                {
                    FileName = this.exePath,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = new UTF8Encoding(false),
                    StandardErrorEncoding = new UTF8Encoding(false),
                    WorkingDirectory = Path.GetDirectoryName(this.exePath)
                };

                var proc = new Process();
                proc.StartInfo = psi;
                proc.EnableRaisingEvents = true;
                proc.OutputDataReceived += OnStdout;
                proc.ErrorDataReceived += OnStderr;

                proc.Start();
                this.job.AddProcess(proc);

                // UTF-8 without BOM so Stockfish never receives a leading BOM byte
                this.stdinWriter = new StreamWriter(proc.StandardInput.BaseStream, new UTF8Encoding(false))
                {
                    AutoFlush = true,
                    NewLine = "\n"
                };

                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                this.process = proc;
            }
        }

        public void SendCommand(string cmd)
        {
            if (string.IsNullOrEmpty(cmd)) return;
            string sanitized = cmd.Replace("\r", " ").Replace("\n", " ").Trim();
            if (sanitized.Length == 0) return;

            lock (this.writeLock)
            {
                if (this.disposed) return;
                if (this.process == null || this.process.HasExited)
                {
                    this.EnsureStarted();
                }
                if (this.stdinWriter != null)
                {
                    try
                    {
                        this.stdinWriter.WriteLine(sanitized);
                    }
                    catch (Exception ex)
                    {
                        this.onError("Engine write failed: " + ex.Message);
                    }
                }
            }
        }

        private void OnStdout(object sender, DataReceivedEventArgs e)
        {
            if (!string.IsNullOrEmpty(e.Data))
            {
                this.onOutputLine(e.Data);
            }
        }

        private void OnStderr(object sender, DataReceivedEventArgs e)
        {
            if (!string.IsNullOrEmpty(e.Data))
            {
                this.onError(e.Data);
            }
        }

        public void Dispose()
        {
            lock (this.writeLock)
            {
                if (this.disposed) return;
                this.disposed = true;

                try
                {
                    if (this.stdinWriter != null)
                    {
                        this.stdinWriter.WriteLine("quit");
                        this.stdinWriter.Flush();
                    }
                }
                catch { }

                if (this.process != null)
                {
                    try
                    {
                        if (!this.process.HasExited)
                        {
                            if (!this.process.WaitForExit(350))
                            {
                                this.process.Kill();
                            }
                        }
                    }
                    catch { }
                    finally
                    {
                        this.process.Dispose();
                        this.process = null;
                    }
                }

                this.job.Dispose();
            }
        }
    }

    internal sealed class ChessoForm : Form
    {
        private readonly bool devMode;
        private readonly string logPath;
        private readonly object logLock = new object();
        private readonly byte[] embeddedHtmlBytes;
        private readonly object jsonLock = new object();
        private readonly JavaScriptSerializer json = new JavaScriptSerializer();

        private WebView2 webView;
        private StockfishProcess engine;
        private bool webViewReady;

        public ChessoForm(bool devMode, string logPath)
        {
            this.devMode = devMode;
            this.logPath = logPath;
            this.embeddedHtmlBytes = LoadEmbeddedHtml();
            Log("ChessoForm created. embeddedHtmlBytes=" + this.embeddedHtmlBytes.Length);

            this.Text = "Chesso — Stockfish 19";
            Rectangle work = Screen.PrimaryScreen.WorkingArea;
            this.Width = Math.Min(1100, Math.Max(460, work.Width - 60));
            this.Height = Math.Min(780, Math.Max(520, work.Height - 60));
            this.MinimumSize = new Size(420, 480);
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(13, 16, 22);

            try
            {
                Icon appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (appIcon != null) this.Icon = appIcon;
            }
            catch { }

            this.webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(255, 13, 16, 22)
            };
            this.Controls.Add(this.webView);

            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            string sfPath = Path.Combine(exeDir, "stockfish.exe");
            if (!File.Exists(sfPath))
            {
                string alt = Path.Combine(exeDir, "engine", "stockfish.exe");
                if (File.Exists(alt)) sfPath = alt;
            }

            this.engine = new StockfishProcess(sfPath, OnEngineLine, OnEngineError);

            this.HandleCreated += OnHandleCreated;
            this.Load += OnFormLoad;
            this.FormClosing += OnFormClosing;
        }

        private static byte[] LoadEmbeddedHtml()
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream stream = asm.GetManifestResourceStream("Chesso.app.html"))
            {
                if (stream == null)
                {
                    return Encoding.UTF8.GetBytes("<html><body style='background:#0d1016;color:#fff;font-family:sans-serif;padding:24px'>Embedded UI resource missing.</body></html>");
                }
                using (var ms = new MemoryStream())
                {
                    stream.CopyTo(ms);
                    return ms.ToArray();
                }
            }
        }

        private void OnHandleCreated(object sender, EventArgs e)
        {
            ApplyDarkTitleBar(this.Handle);
        }

        private static void ApplyDarkTitleBar(IntPtr hwnd)
        {
            try
            {
                int dark = 1;
                if (NativeMethods.DwmSetWindowAttribute(hwnd, NativeMethods.DWMWA_USE_IMMERSIVE_DARK_MODE, ref dark, sizeof(int)) != 0)
                {
                    NativeMethods.DwmSetWindowAttribute(hwnd, NativeMethods.DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1, ref dark, sizeof(int));
                }
            }
            catch { }
        }

        private async void OnFormLoad(object sender, EventArgs e)
        {
            try
            {
                string userDataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Chesso",
                    "WebView2");

                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
                await this.webView.EnsureCoreWebView2Async(env);

                CoreWebView2 core = this.webView.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = this.devMode;
                core.Settings.AreDevToolsEnabled = this.devMode;
                core.Settings.AreBrowserAcceleratorKeysEnabled = this.devMode;
                core.Settings.IsZoomControlEnabled = false;

                core.AddWebResourceRequestedFilter("https://chesso.app/*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += OnWebResourceRequested;
                core.WebMessageReceived += OnWebMessageReceived;
                core.NavigationCompleted += OnNavigationCompleted;

                this.webViewReady = true;
                this.engine.EnsureStarted();

                Log("Navigating to https://chesso.app/index.html");
                core.Navigate("https://chesso.app/index.html");
            }
            catch (Exception ex)
            {
                Log("OnFormLoad exception: " + ex.ToString());
                MessageBox.Show(
                    "Chesso requires Microsoft Edge WebView2 Runtime.\n\nDetails: " + ex.Message,
                    "Chesso Startup Error",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                this.Close();
            }
        }

        private void Log(string msg)
        {
            if (string.IsNullOrEmpty(this.logPath)) return;
            try
            {
                lock (this.logLock)
                {
                    File.AppendAllText(this.logPath, DateTime.Now.ToString("HH:mm:ss.fff") + " " + msg + "\r\n");
                }
            }
            catch { }
        }

        private void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            Log("NavigationCompleted: IsSuccess=" + e.IsSuccess + " Status=" + e.WebErrorStatus);
        }

        private void OnWebResourceRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            string uri = e.Request.Uri ?? "";
            Log("WebResourceRequested: " + uri);
            if (uri.Equals("https://chesso.app/", StringComparison.OrdinalIgnoreCase) ||
                uri.Equals("https://chesso.app/index.html", StringComparison.OrdinalIgnoreCase))
            {
                var ms = new MemoryStream(this.embeddedHtmlBytes, false);
                e.Response = this.webView.CoreWebView2.Environment.CreateWebResourceResponse(
                    ms,
                    200,
                    "OK",
                    "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store");
            }
            else
            {
                e.Response = this.webView.CoreWebView2.Environment.CreateWebResourceResponse(
                    Stream.Null,
                    204,
                    "No Content",
                    "");
            }
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                string raw = e.WebMessageAsJson;
                Log("WebMessageReceived: " + raw);
                Dictionary<string, object> msg;
                lock (this.jsonLock)
                {
                    msg = this.json.Deserialize<Dictionary<string, object>>(raw);
                }
                if (msg == null) return;

                object typeObj;
                if (!msg.TryGetValue("type", out typeObj) || typeObj == null) return;
                string msgType = typeObj.ToString();

                if (msgType == "init")
                {
                    this.engine.EnsureStarted();
                    PostJson(new Dictionary<string, object>
                    {
                        { "type", "meta" },
                        { "cores", Environment.ProcessorCount }
                    });
                }
                else if (msgType == "uci")
                {
                    object cmdObj;
                    if (msg.TryGetValue("cmd", out cmdObj) && cmdObj != null)
                    {
                        this.engine.SendCommand(cmdObj.ToString());
                    }
                }
                else if (msgType == "log")
                {
                    object mObj;
                    if (msg.TryGetValue("message", out mObj) && mObj != null)
                    {
                        Log("JS: " + mObj.ToString());
                    }
                }
            }
            catch (Exception ex)
            {
                Log("OnWebMessageReceived error: " + ex.ToString());
            }
        }

        private void OnEngineLine(string line)
        {
            Log("SF stdout: " + line);
            PostJson(new Dictionary<string, object>
            {
                { "type", "uci" },
                { "line", line }
            });
        }

        private void OnEngineError(string message)
        {
            Log("SF error: " + message);
            PostJson(new Dictionary<string, object>
            {
                { "type", "error" },
                { "message", message }
            });
        }

        private void PostJson(Dictionary<string, object> payload)
        {
            if (this.IsDisposed || !this.webViewReady) return;
            string serialized;
            lock (this.jsonLock)
            {
                serialized = this.json.Serialize(payload);
            }

            if (this.InvokeRequired)
            {
                try
                {
                    this.BeginInvoke((MethodInvoker)delegate
                    {
                        if (!this.IsDisposed && this.webView != null && this.webView.CoreWebView2 != null)
                        {
                            this.webView.CoreWebView2.PostWebMessageAsJson(serialized);
                        }
                    });
                }
                catch (Exception ex)
                {
                    Log("PostJson BeginInvoke error: " + ex.Message);
                }
            }
            else if (this.webView != null && this.webView.CoreWebView2 != null)
            {
                this.webView.CoreWebView2.PostWebMessageAsJson(serialized);
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            this.webViewReady = false;
            if (this.engine != null)
            {
                this.engine.Dispose();
                this.engine = null;
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            try
            {
                if (!NativeMethods.SetProcessDpiAwarenessContext(NativeMethods.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
                {
                    NativeMethods.SetProcessDPIAware();
                }
            }
            catch
            {
                try { NativeMethods.SetProcessDPIAware(); } catch { }
            }

            bool devMode = false;
            string logPath = null;
            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], "--dev", StringComparison.OrdinalIgnoreCase))
                {
                    devMode = true;
                }
                else if (string.Equals(args[i], "--log", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    logPath = args[++i];
                }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new ChessoForm(devMode, logPath));
        }
    }
}
