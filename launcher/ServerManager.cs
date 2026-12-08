// Démarre, arrête et relance le serveur Node de RoadDeck, sans fenêtre console.
// - node : <RoadDeck>\node\node.exe (version publiée) sinon celui du PATH
// - code de sortie 75 : relance demandée par le serveur (nouvelle carte générée), relance immédiate
// - le processus est rattaché à un « job » Windows : si le lanceur s'arrête brutalement, Node s'arrête avec lui
// - arrêt propre : POST /api/connect/quit (le serveur retire son annonce mDNS et sa publication /go), puis arrêt forcé
// - journal : <RoadDeck>\server\roaddeck.log (l'ancien est gardé en roaddeck.old.log au-delà de 2 Mo)
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace RoadDeck.Launcher
{
    enum ServerState { Stopped, Starting, Running, External, Error }

    sealed class ServerManager : IDisposable
    {
        readonly Options opt;
        Process proc;
        StreamWriter log;
        readonly object logLock = new object();
        IntPtr job = IntPtr.Zero;
        bool stopping;
        DateTime startedAt;
        int quickCrashes;

        public ServerState State { get; private set; } = ServerState.Stopped;
        // variables ajoutées par le lanceur (ROADDECK_UPDATES_DIR : dossier des mises à jour, server/autoinstall.js)
        public readonly System.Collections.Generic.Dictionary<string, string> Env = new System.Collections.Generic.Dictionary<string, string>();
        public string Detail { get; private set; } = "";
        public event Action Changed;

        public string ServerDir => Path.Combine(opt.Root, "server");
        public string LogFile => Path.Combine(ServerDir, opt.Port == 8080 ? "roaddeck.log" : "roaddeck-" + opt.Port + ".log");
        public string BaseUrl => "http://127.0.0.1:" + opt.Port;

        public ServerManager(Options opt)
        {
            this.opt = opt;
            job = CreateKillOnCloseJob();
        }

        void Set(ServerState s, string detail = "")
        {
            State = s;
            Detail = detail;
            try { Changed?.Invoke(); } catch { }
        }

        public string NodePath()
        {
            var bundled = Path.Combine(opt.Root, "node", "node.exe");
            if (File.Exists(bundled)) return bundled;
            foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            {
                try
                {
                    var p = Path.Combine(dir.Trim().Trim('"'), "node.exe");
                    if (dir.Trim().Length > 0 && File.Exists(p)) return p;
                }
                catch { }
            }
            return null;
        }

        // ------------------------------------------------------------------ démarrage
        public void Start()
        {
            if (proc != null && !proc.HasExited) return;
            stopping = false;
            Set(ServerState.Starting, "Démarrage…");
            Task.Run(() =>
            {
                // un serveur RoadDeck tourne déjà sur ce port (start.bat, ancienne version...) : on le signale
                if (Http.Get(BaseUrl + "/api/info", 1200) != null)
                {
                    Set(ServerState.External, "Un autre RoadDeck utilise déjà le port " + opt.Port);
                    return;
                }
                Launch();
            });
        }

        void Launch()
        {
            var node = NodePath();
            if (node == null) { Set(ServerState.Error, "Node.js introuvable (dossier node\\ absent)"); return; }
            if (!Directory.Exists(Path.Combine(ServerDir, "node_modules"))) { Set(ServerState.Error, "Dépendances du serveur absentes (server\\node_modules)"); return; }
            OpenLog();
            var psi = new ProcessStartInfo(node, "index.js")
            {
                WorkingDirectory = ServerDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            psi.EnvironmentVariables["ROADDECK_LAUNCHER"] = "1";
            psi.EnvironmentVariables["ROADDECK_PORT"] = opt.Port.ToString();
            psi.EnvironmentVariables["ROADDECK_HTTPS_PORT"] = opt.HttpsPort.ToString();
            psi.EnvironmentVariables["FORCE_COLOR"] = "0";
            psi.EnvironmentVariables["NO_COLOR"] = "1";
            foreach (var kv in Env) psi.EnvironmentVariables[kv.Key] = kv.Value;
            foreach (var kv in opt.Env) psi.EnvironmentVariables[kv.Key] = kv.Value;
            try
            {
                var p = new Process { StartInfo = psi, EnableRaisingEvents = true };
                p.OutputDataReceived += (s, e) => { if (e.Data != null) WriteLog(e.Data); };
                p.ErrorDataReceived += (s, e) => { if (e.Data != null) WriteLog(e.Data); };
                p.Exited += OnExited;
                p.Start();
                if (job != IntPtr.Zero) AssignProcessToJobObject(job, p.Handle);
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                proc = p;
                startedAt = DateTime.UtcNow;
                WriteLog($"[Lanceur] serveur démarré (PID {p.Id}, {node})");
            }
            catch (Exception e)
            {
                Set(ServerState.Error, "Impossible de lancer Node.js : " + e.Message);
                return;
            }
            // prêt quand /api/info répond
            for (int i = 0; i < 60 && !stopping; i++)
            {
                if (proc == null || proc.HasExited) return;
                if (Http.Get(BaseUrl + "/api/info", 1000) != null) { Set(ServerState.Running, "En marche"); return; }
                Thread.Sleep(500);
            }
            if (!stopping && proc != null && !proc.HasExited) Set(ServerState.Running, "En marche (lent à répondre)");
        }

        void OnExited(object sender, EventArgs e)
        {
            var p = (Process)sender;
            int code = 0;
            try { code = p.ExitCode; } catch { }
            if (p != proc) return;
            proc = null;
            WriteLog($"[Lanceur] serveur arrêté (code {code})");
            if (stopping) { Set(ServerState.Stopped, "Arrêté"); return; }
            if (code == 75) { WriteLog("[Lanceur] relance demandée par RoadDeck"); Set(ServerState.Starting, "Relance…"); Task.Run(Launch); return; }
            // arrêt inattendu : une relance automatique si le serveur avait bien tourné, sinon on montre l'erreur
            bool quick = (DateTime.UtcNow - startedAt).TotalSeconds < 20;
            quickCrashes = quick ? quickCrashes + 1 : 0;
            string why = LastError() ?? ("code " + code);
            if (quickCrashes == 0 || quickCrashes == 1 && !PortBusy())
            {
                Set(ServerState.Starting, "Relance après un arrêt inattendu…");
                Task.Run(() => { Thread.Sleep(2000); if (!stopping) Launch(); });
                return;
            }
            Set(ServerState.Error, why);
        }

        bool PortBusy() => Http.Get(BaseUrl + "/api/info", 800) != null;

        // dernière ligne d'erreur parlante du journal
        string LastError()
        {
            try
            {
                string[] lines;
                using (var fs = new FileStream(LogFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var r = new StreamReader(fs, Encoding.UTF8))
                    lines = r.ReadToEnd().Split('\n');
                var l = lines.Reverse().Take(40).FirstOrDefault(x => Regex.IsMatch(x, "déjà utilisé|EADDRINUSE|Error|erreur", RegexOptions.IgnoreCase));
                return l?.Trim();
            }
            catch { return null; }
        }

        // ------------------------------------------------------------------ arrêt
        public void Stop(Action done = null)
        {
            stopping = true;
            var p = proc;
            Task.Run(() =>
            {
                if (p != null && !p.HasExited)
                {
                    Http.Post(BaseUrl + "/api/connect/quit", 1500);
                    if (!p.WaitForExit(3000)) { try { p.Kill(); p.WaitForExit(2000); } catch { } }
                }
                if (State != ServerState.Stopped) Set(ServerState.Stopped, "Arrêté");
                done?.Invoke();
            });
        }

        public void Restart()
        {
            Stop(() => { Thread.Sleep(300); Start(); });
        }

        // Serveur lancé hors du lanceur (start.bat...) : arrêt du processus node qui écoute sur le port, puis démarrage
        public void TakeOver()
        {
            Set(ServerState.Starting, "Reprise du serveur déjà lancé…");
            Task.Run(() =>
            {
                Http.Post(BaseUrl + "/api/connect/quit", 1500);
                Thread.Sleep(1500);
                int pid = ListeningPid(opt.Port);
                if (pid > 0)
                {
                    try
                    {
                        var p = Process.GetProcessById(pid);
                        if (p.ProcessName.Equals("node", StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(3000); }
                    }
                    catch { }
                }
                Thread.Sleep(500);
                if (PortBusy()) { Set(ServerState.External, "Le port " + opt.Port + " reste occupé par un autre programme"); return; }
                Launch();
            });
        }

        static int ListeningPid(int port)
        {
            try
            {
                var psi = new ProcessStartInfo("netstat", "-ano -p TCP") { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true };
                using (var p = Process.Start(psi))
                {
                    string all = p.StandardOutput.ReadToEnd();
                    foreach (var line in all.Split('\n'))
                    {
                        var m = Regex.Match(line, @"^\s*TCP\s+\S+:(\d+)\s+\S+\s+\S+\s+(\d+)\s*$");
                        if (m.Success && m.Groups[1].Value == port.ToString() && line.Contains("LISTEN")) return int.Parse(m.Groups[2].Value);
                    }
                    // netstat en français : « LISTENING » reste en anglais ; repli sur toute ligne du port
                    foreach (var line in all.Split('\n'))
                    {
                        var m = Regex.Match(line, @"^\s*TCP\s+(0\.0\.0\.0|\[::\]):(\d+)\s+\S+\s+\S+\s+(\d+)\s*$");
                        if (m.Success && m.Groups[2].Value == port.ToString()) return int.Parse(m.Groups[3].Value);
                    }
                }
            }
            catch { }
            return 0;
        }

        // ------------------------------------------------------------------ journal
        void OpenLog()
        {
            lock (logLock)
            {
                if (log != null) return;
                try
                {
                    Directory.CreateDirectory(ServerDir);
                    var fi = new FileInfo(LogFile);
                    if (fi.Exists && fi.Length > 2 * 1024 * 1024)
                    {
                        var old = Path.ChangeExtension(LogFile, ".old.log");
                        File.Delete(old);
                        File.Move(LogFile, old);
                    }
                    var fs = new FileStream(LogFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
                    log = new StreamWriter(fs, new UTF8Encoding(false)) { AutoFlush = true };
                    log.WriteLine();
                    log.WriteLine($"===== RoadDeck {DateTime.Now:yyyy-MM-dd HH:mm:ss} (lanceur, port {opt.Port}) =====");
                }
                catch { log = null; }
            }
        }

        static readonly Regex Ansi = new Regex(@"\x1B\[[0-9;]*[A-Za-z]");
        void WriteLog(string line)
        {
            lock (logLock)
            {
                try { log?.WriteLine(Ansi.Replace(line, "")); } catch { }
            }
        }

        public void Dispose()
        {
            try { if (proc != null && !proc.HasExited) proc.Kill(); } catch { }
            lock (logLock) { try { log?.Dispose(); } catch { } log = null; }
            if (job != IntPtr.Zero) { CloseHandle(job); job = IntPtr.Zero; }
        }

        // ------------------------------------------------------------------ job Windows (arrêt de Node avec le lanceur)
        [StructLayout(LayoutKind.Sequential)]
        struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
        [StructLayout(LayoutKind.Sequential)]
        struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string name);
        [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int len);
        [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

        static IntPtr CreateKillOnCloseJob()
        {
            try
            {
                var h = CreateJobObject(IntPtr.Zero, null);
                if (h == IntPtr.Zero) return IntPtr.Zero;
                var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                if (!SetInformationJobObject(h, 9, ref info, Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)))) { CloseHandle(h); return IntPtr.Zero; }
                return h;
            }
            catch { return IntPtr.Zero; }
        }
    }

    // Petites requêtes HTTP locales (127.0.0.1 : jamais de proxy)
    static class Http
    {
        public static string Get(string url, int timeoutMs)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.Proxy = null;
                using (var res = (HttpWebResponse)req.GetResponse())
                using (var r = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                    return r.ReadToEnd();
            }
            catch { return null; }
        }

        public static bool Post(string url, int timeoutMs)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "POST";
                req.Timeout = timeoutMs;
                req.Proxy = null;
                req.Headers["X-RoadDeck"] = "launcher";
                req.ContentType = "application/json";
                var body = Encoding.UTF8.GetBytes("{}");
                req.ContentLength = body.Length;
                using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
                using (var res = (HttpWebResponse)req.GetResponse()) return (int)res.StatusCode < 300;
            }
            catch { return false; }
        }
    }
}
