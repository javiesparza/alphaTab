// The alphaTab tray app for Windows. install.ps1 compiles it into alphaTab.exe with the .NET
// Framework compiler that ships with Windows. It runs launcher.mjs, which updates and serves
// alphaTab, shows its progress in the tray and opens the player in the browser.
//
//   alphaTab.exe [--no-browser]   Starts alphaTab, or opens the player if alphaTab already runs.
//   alphaTab.exe --stop           Stops a running alphaTab.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class Program
{
    // Shared with earlier builds, so that a new build can stop a running older one.
    internal const string Instance = @"Local\AlphaTabLauncher_618473a0114c43789ab94e31fd5969bb";
    internal static readonly string InstallDirectory = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "alphaTabLauncher");
    internal static readonly string LogPath = Path.Combine(InstallDirectory, "launcher.log");

    [STAThread]
    private static int Main(string[] args)
    {
        bool noBrowser = Array.IndexOf(args, "--no-browser") >= 0;
        bool stop = Array.IndexOf(args, "--stop") >= 0;
        try
        {
            foreach (string argument in args)
            {
                if (argument != "--no-browser" && argument != "--stop")
                    throw new ArgumentException("Unknown launcher argument: " + argument);
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Directory.CreateDirectory(InstallDirectory);

            using (var openSignal = new EventWaitHandle(false, EventResetMode.AutoReset, Instance + "_open"))
            using (var stopSignal = new EventWaitHandle(false, EventResetMode.AutoReset, Instance + "_stop"))
            {
                bool firstInstance;
                using (var mutex = new Mutex(true, Instance, out firstInstance))
                {
                    if (!firstInstance)
                    {
                        if (stop)
                            stopSignal.Set();
                        else if (!noBrowser)
                            openSignal.Set();
                        return 0;
                    }

                    try
                    {
                        if (stop)
                            return 0;

                        using (var context = new LauncherContext(openSignal, stopSignal, noBrowser))
                            Application.Run(context);
                    }
                    finally
                    {
                        mutex.ReleaseMutex();
                    }
                }
            }
            return Environment.ExitCode;
        }
        catch (Exception error)
        {
            string message = "alphaTab could not start.\r\n\r\n" + error.Message;
            Console.Error.WriteLine(message);
            if (!noBrowser)
                MessageBox.Show(message, "alphaTab", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

internal sealed class LauncherContext : ApplicationContext
{
    // Covers a first start that downloads alphaTab and installs its dependencies.
    private static readonly TimeSpan StartupLimit = TimeSpan.FromMinutes(20);
    private const string UpdateText = "Restart and update";

    private readonly EventWaitHandle openSignal;
    private readonly EventWaitHandle stopSignal;
    private readonly bool noBrowser;
    private readonly StreamWriter log;
    private readonly object logLock = new object();
    private readonly NotifyIcon tray;
    private readonly ContextMenuStrip menu;
    private readonly ToolStripMenuItem openItem;
    private readonly ToolStripMenuItem updateItem;
    private readonly System.Windows.Forms.Timer timer;
    private readonly Stopwatch startup = new Stopwatch();
    private volatile Process worker;
    private volatile string playerUrl;
    private volatile string outputError;
    private volatile string status = "starting";
    private volatile string version;
    private volatile string availableVersion;
    private string announcedVersion;
    private string shownText;
    private bool logClosed;
    private bool openRequested;
    private bool started;
    private bool stopped;

    internal LauncherContext(EventWaitHandle openSignal, EventWaitHandle stopSignal, bool noBrowser)
    {
        this.openSignal = openSignal;
        this.stopSignal = stopSignal;
        this.noBrowser = noBrowser;
        openRequested = !noBrowser;
        log = new StreamWriter(Program.LogPath, false, new UTF8Encoding(false));
        log.AutoFlush = true;
        WriteLog("Starting alphaTab from " + Program.InstallDirectory);

        menu = new ContextMenuStrip();
        openItem = new ToolStripMenuItem("Open alphaTab");
        openItem.Enabled = false;
        openItem.Click += delegate { openRequested = true; };
        menu.Items.Add(openItem);
        updateItem = new ToolStripMenuItem(UpdateText);
        updateItem.Click += delegate { Restart(); };
        menu.Items.Add(updateItem);
        var logItem = new ToolStripMenuItem("Open launcher log");
        logItem.Click += delegate
        {
            try
            {
                Process.Start(new ProcessStartInfo("notepad.exe", Quote(Program.LogPath))
                {
                    UseShellExecute = true
                });
            }
            catch (Exception error)
            {
                ReportError(error);
            }
        };
        menu.Items.Add(logItem);
        menu.Items.Add(new ToolStripSeparator());
        var exitItem = new ToolStripMenuItem("Stop alphaTab and exit");
        exitItem.Click += delegate { ExitThread(); };
        menu.Items.Add(exitItem);

        tray = new NotifyIcon
        {
            Icon = SystemIcons.Application,
            Text = "alphaTab - starting",
            ContextMenuStrip = menu,
            Visible = true
        };
        tray.DoubleClick += delegate { openRequested = true; };
        timer = new System.Windows.Forms.Timer { Interval = 250 };
        timer.Tick += Tick;
        timer.Start();
    }

    private static string Quote(string value)
    {
        return "\"" + value + "\"";
    }

    private void WriteLog(string message)
    {
        lock (logLock)
        {
            if (!logClosed)
                log.WriteLine(DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + message);
        }
    }

    private void StartWorker()
    {
        string node = Path.Combine(Program.InstallDirectory, "node", "node.exe");
        string script = Path.Combine(Program.InstallDirectory, "launcher.mjs");
        if (!File.Exists(node) || !File.Exists(script))
            throw new FileNotFoundException(
                "The launcher installation is incomplete. Run launcher\\install.cmd from the alphaTab repository again.\r\n"
                + Program.InstallDirectory);

        var startInfo = new ProcessStartInfo
        {
            FileName = node,
            Arguments = Quote(script) + " serve --stdin",
            WorkingDirectory = Program.InstallDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        startInfo.EnvironmentVariables["NO_COLOR"] = "1";
        var process = new Process { StartInfo = startInfo };
        process.OutputDataReceived += ReceiveOutput;
        process.ErrorDataReceived += ReceiveOutput;
        if (!process.Start())
            throw new InvalidOperationException("Windows did not start the alphaTab server.");
        worker = process;
        started = true;
        startup.Restart();
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
    }

    private static bool TryRead(string line, string prefix, out string value)
    {
        value = line.StartsWith(prefix, StringComparison.Ordinal) ? line.Substring(prefix.Length) : null;
        return value != null;
    }

    private void ReceiveOutput(object sender, DataReceivedEventArgs args)
    {
        // Output of a server stopped for a restart must not affect its successor.
        if (args.Data == null || sender != worker)
            return;
        WriteLog(args.Data);
        string value;
        if (TryRead(args.Data, "ALPHATAB_STATUS=", out value))
        {
            status = value;
            return;
        }
        if (TryRead(args.Data, "ALPHATAB_VERSION=", out value))
        {
            version = value;
            return;
        }
        if (TryRead(args.Data, "ALPHATAB_UPDATE=", out value))
        {
            availableVersion = value;
            return;
        }
        if (!TryRead(args.Data, "ALPHATAB_READY=", out value))
            return;

        Uri address;
        if (!Uri.TryCreate(value, UriKind.Absolute, out address)
            || address.Scheme != "http"
            || address.Host != "127.0.0.1"
            || address.AbsolutePath != "/demos/control/")
        {
            outputError = "The alphaTab server returned an invalid player address.";
            return;
        }
        playerUrl = address.AbsoluteUri;
    }

    private void Tick(object sender, EventArgs args)
    {
        try
        {
            if (stopSignal.WaitOne(0))
            {
                ExitThread();
                return;
            }
            if (openSignal.WaitOne(0))
                openRequested = true;
            if (!started)
                StartWorker();
            if (outputError != null)
                throw new InvalidOperationException(outputError);
            if (worker.HasExited)
                throw new InvalidOperationException(
                    "The alphaTab server stopped (exit code " + worker.ExitCode + ").\r\n"
                    + "See the launcher log for details.");
            AnnounceUpdate();
            if (playerUrl == null)
            {
                ShowStatus(status);
                if (startup.Elapsed > StartupLimit)
                    throw new TimeoutException("The alphaTab server did not become ready within "
                        + StartupLimit.TotalMinutes + " minutes.");
                return;
            }

            openItem.Enabled = true;
            ShowStatus(version == null ? "running" : "running " + version);
            if (openRequested)
            {
                openRequested = false;
                Process.Start(new ProcessStartInfo(playerUrl) { UseShellExecute = true });
                WriteLog("Opened browser: " + playerUrl);
            }
        }
        catch (Exception error)
        {
            Fail(error);
        }
    }

    // Reports an error once and exits; the timer would otherwise report it again on every tick.
    private void Fail(Exception error)
    {
        timer.Stop();
        Environment.ExitCode = 1;
        ReportError(error);
        ExitThread();
    }

    private void ShowStatus(string text)
    {
        string value = "alphaTab - " + text;
        // The longest tooltip Windows Forms accepts.
        if (value.Length > 63)
            value = value.Substring(0, 63);
        if (value == shownText)
            return;
        shownText = value;
        tray.Text = value;
    }

    private void AnnounceUpdate()
    {
        string available = availableVersion;
        if (available == null || available == announcedVersion)
            return;
        announcedVersion = available;
        updateItem.Text = UpdateText + " to " + available;
        WriteLog("Update available: " + available);
        tray.ShowBalloonTip(10000, "alphaTab update available",
            "Version " + available + " is on GitHub. Right-click the alphaTab icon and choose "
            + UpdateText + ".", ToolTipIcon.Info);
    }

    private void Restart()
    {
        if (stopped)
            return;
        try
        {
            WriteLog("Restarting to update alphaTab.");
            StopServer();
            playerUrl = null;
            outputError = null;
            version = null;
            availableVersion = null;
            announcedVersion = null;
            status = "restarting";
            updateItem.Text = UpdateText;
            openItem.Enabled = false;
            // The next tick starts the server again; an open player page reconnects by itself.
        }
        catch (Exception error)
        {
            Fail(error);
        }
    }

    private void ReportError(Exception error)
    {
        WriteLog("ERROR: " + error);
        if (!noBrowser)
            MessageBox.Show(
                "alphaTab encountered a problem.\r\n\r\n" + error.Message
                + "\r\n\r\nLog: " + Program.LogPath,
                "alphaTab", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    private void StopServer()
    {
        Process current = worker;
        if (current == null)
            return;
        try
        {
            if (!current.HasExited)
            {
                current.StandardInput.Close();
                if (!current.WaitForExit(10000))
                {
                    WriteLog("The server did not stop gracefully; terminating it and its child processes.");
                    KillTree(current);
                }
            }
            // Also waits until all of its output was logged.
            current.WaitForExit();
            WriteLog("alphaTab server stopped.");
        }
        finally
        {
            worker = null;
            started = false;
            current.Dispose();
        }
    }

    private static void KillTree(Process process)
    {
        try
        {
            var startInfo = new ProcessStartInfo("taskkill.exe", "/T /F /PID " + process.Id)
            {
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using (Process taskkill = Process.Start(startInfo))
                taskkill.WaitForExit(10000);
        }
        catch (Exception)
        {
            // Falls back to ending the server process alone.
        }
        if (!process.HasExited)
            process.Kill();
    }

    private void Shutdown()
    {
        if (stopped)
            return;
        stopped = true;
        timer.Stop();
        try
        {
            StopServer();
        }
        catch (Exception error)
        {
            Environment.ExitCode = 1;
            ReportError(error);
        }
        finally
        {
            tray.Visible = false;
            tray.Dispose();
            menu.Dispose();
            timer.Dispose();
            lock (logLock)
            {
                logClosed = true;
                log.Dispose();
            }
        }
    }

    protected override void ExitThreadCore()
    {
        Shutdown();
        base.ExitThreadCore();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
            Shutdown();
        base.Dispose(disposing);
    }
}
