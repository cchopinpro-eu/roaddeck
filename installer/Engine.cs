// Moteur de l'installeur : paquet embarqué, détection du jeu, arrêt de RoadDeck, appel de install.ps1 (silencieux).
// La logique d'installation reste dans packaging\install.ps1 (la même que Installer.bat du zip « portable ») :
// l'exe ne fait que la préparer, la lancer et suivre ses « Étape n/6 : ... ».
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;
using RoadDeck.Launcher;

namespace RoadDeck.Setup
{
    sealed class Choices
    {
        public bool Screen = true, Firewall, Voice;
        public bool? LaunchWithGame;
        public string GameDir;
    }

    sealed class Result
    {
        public int Code;          // 0 terminé, 1 erreur, 2 jeu introuvable, 3 jeu lancé
        public string Message;
        public Result(int code, string message) { Code = code; Message = message; }
    }

    sealed class Engine
    {
        readonly SetupOptions o;
        readonly object logLock = new object();
        public event Action<string> Log;
        public event Action<int, string> Progress; // pourcentage (0-100, -1 : sans changement), texte de l'étape

        public string Target => o.Target;
        public string DocumentsDir => string.IsNullOrEmpty(o.DocumentsDir) ? GameLocator.DefaultDocumentsDir() : o.DocumentsDir;
        public string PackageVersion { get; }
        public string InstalledVersion { get; }
        public string PackageError { get; }
        public bool StoppedRoadDeck { get; private set; } // RoadDeck arrêté pendant l'installation (à rouvrir)

        public Engine(SetupOptions o)
        {
            this.o = o;
            try { File.WriteAllText(o.Log, $"RoadDeck-Setup {DateTime.Now:s}\r\n", new UTF8Encoding(true)); } catch { }
            try
            {
                using (var s = OpenPackage())
                using (var zip = new ZipArchive(s, ZipArchiveMode.Read))
                {
                    var v = zip.Entries.Where(e => e.Name.Equals("VERSION.txt", StringComparison.OrdinalIgnoreCase)).OrderBy(e => e.FullName.Length).FirstOrDefault();
                    if (zip.Entries.All(e => !e.Name.Equals("install.ps1", StringComparison.OrdinalIgnoreCase))) throw new InvalidDataException("install.ps1 absent du paquet");
                    if (v != null) using (var r = new StreamReader(v.Open())) PackageVersion = FirstWord(r.ReadToEnd());
                }
            }
            catch (Exception e) { PackageError = e.Message; }
            try { InstalledVersion = FirstWord(File.ReadAllText(Path.Combine(o.Target, "VERSION.txt"))); } catch { }
            if (InstalledVersion != null && !File.Exists(Path.Combine(o.Target, "server", "index.js"))) InstalledVersion = null;
        }

        static string FirstWord(string s) { s = (s ?? "").Trim(); int sp = s.IndexOf(' '); return sp > 0 ? s.Substring(0, sp) : s; }

        Stream OpenPackage()
        {
            if (!string.IsNullOrEmpty(o.Package)) return File.OpenRead(o.Package);
            var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip");
            if (s == null) throw new FileNotFoundException("paquet absent de cet exe (compilé sans -p:Payload) : relancez avec /paquet=<zip>");
            return s;
        }

        void Say(string line)
        {
            lock (logLock) { try { File.AppendAllText(o.Log, line + "\r\n", Encoding.UTF8); } catch { } }
            Log?.Invoke(line);
        }
        void Report(int pct, string text) { if (text != null) Say("== " + text); Progress?.Invoke(pct, text); }

        // ------------------------------------------------------------------ état actuel (choix proposés par la fenêtre)
        public string FindGame() => !string.IsNullOrEmpty(o.GameDir) ? (GameLocator.IsGameDir(o.GameDir) ? Path.GetFullPath(o.GameDir) : null) : GameLocator.Find(DocumentsDir);

        // pare-feu déjà ouvert par une installation précédente (install.json)
        public bool FirewallDone()
        {
            try { return Regex.IsMatch(File.ReadAllText(Path.Combine(o.Target, "install.json")), "\"firewall\"\\s*:\\s*true"); } catch { return false; }
        }

        // voix déjà téléchargée (server\tools\install-piper.ps1 -Minimal : %LOCALAPPDATA%\RoadDeck\piper)
        public static bool VoicePresent()
        {
            var root = Environment.GetEnvironmentVariable("ROADDECK_PIPER_DIR");
            if (string.IsNullOrEmpty(root)) root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RoadDeck", "piper");
            return File.Exists(Path.Combine(root, "piper", "piper.exe")) && File.Exists(Path.Combine(root, "voices", "fr_FR-siwis-medium.onnx"));
        }

        // « Démarrer avec le jeu » : LaunchWithGame de la clé (absent = oui) ; clé de test ou « aucune » : oui
        public bool LaunchWithGameSetting()
        {
            var k = o.RegistryKey ?? "";
            if (!k.StartsWith(@"HKCU:\", StringComparison.OrdinalIgnoreCase)) return true;
            try { using (var key = Registry.CurrentUser.OpenSubKey(k.Substring(6))) return !(key?.GetValue("LaunchWithGame") is int v) || v != 0; }
            catch { return true; }
        }

        public static bool GameRunning(string gameDir) => GameLocator.GameRunningIn(gameDir);

        // ------------------------------------------------------------------ installation
        public Result Run(Choices c)
        {
            string tmp = null;
            try
            {
                if (PackageError != null) return Fail(1, "Paquet d'installation illisible : " + PackageError);
                // jamais par-dessus un dossier de développement (dépôt git, sources du lanceur)
                if (Directory.Exists(Path.Combine(o.Target, ".git")) || File.Exists(Path.Combine(o.Target, ".git")) || File.Exists(Path.Combine(o.Target, "launcher", "RoadDeck.Launcher.csproj")))
                    return Fail(1, "Le dossier " + o.Target + " contient les sources de RoadDeck (dossier de développement) : rien n'est installé par-dessus.");
                Report(2, "Recherche du jeu");
                var game = string.IsNullOrEmpty(c.GameDir) ? FindGame() : c.GameDir;
                if (!GameLocator.IsGameDir(game)) return Fail(2, "Euro Truck Simulator 2 introuvable : indiquez son dossier (celui qui contient bin, base.scs, def.scs).");
                game = Path.GetFullPath(game);
                Say("Jeu : " + game);
                if (GameRunning(game)) return Fail(3, "Euro Truck Simulator 2 est lancé : fermez le jeu (ses plugins sont verrouillés), puis réessayez.");

                // 1. paquet -> dossier temporaire
                tmp = Path.Combine(Path.GetTempPath(), "RoadDeck-Setup-" + Guid.NewGuid().ToString("N").Substring(0, 8));
                var pkg = Extract(tmp, 4, 40);

                // 2. RoadDeck lancé depuis le dossier d'installation : arrêt propre (mise à jour)
                StopRoadDeck();

                // 3. install.ps1 en mode silencieux
                var args = new StringBuilder("-NoProfile -ExecutionPolicy Bypass -File ").Append(Q(Path.Combine(pkg, "install.ps1")));
                args.Append(" -Silencieux -SortieUtf8 -Destination ").Append(Q(o.Target)).Append(" -Game ").Append(Q(game));
                if (!string.IsNullOrEmpty(o.DocumentsDir)) args.Append(" -Documents ").Append(Q(o.DocumentsDir));
                if (!string.IsNullOrEmpty(o.ShortcutsDir)) args.Append(" -Raccourcis ").Append(Q(o.ShortcutsDir));
                args.Append(" -CleRegistre ").Append(Q(o.RegistryKey));
                args.Append(" -PareFeu ").Append(c.Firewall ? "oui" : "non").Append(" -Voix ").Append(c.Voice ? "oui" : "non");
                if (c.LaunchWithGame.HasValue) args.Append(" -LancementAuto ").Append(c.LaunchWithGame.Value ? "oui" : "non");
                if (!c.Screen) args.Append(" -SansEcranGPS");
                if (o.NoShortcuts) args.Append(" -SansRaccourcis");
                int code = RunInstallScript(pkg, args.ToString(), out string last);
                if (code == 3) return Fail(3, "Euro Truck Simulator 2 est lancé : fermez le jeu, puis réessayez.");
                if (code == 2) return Fail(2, "Euro Truck Simulator 2 introuvable : indiquez son dossier.");
                if (code != 0) return Fail(1, "L'installation a échoué" + (string.IsNullOrEmpty(last) ? "." : " : " + last));
                if (!File.Exists(Path.Combine(o.Target, "server", "index.js"))) return Fail(1, "L'installation n'a pas copié RoadDeck dans " + o.Target + ".");
                Report(100, InstalledVersion == null ? "RoadDeck est installé" : "RoadDeck est à jour");
                return new Result(0, null);
            }
            catch (Exception e) { return Fail(1, "Installation impossible : " + e.Message); }
            finally
            {
                if (tmp != null) try { Directory.Delete(tmp, true); } catch { }
            }
        }

        Result Fail(int code, string message) { Say("ÉCHEC (" + code + ") : " + message); return new Result(code, message); }

        // argument entre guillemets pour la ligne de commande (pas de \ final : il échapperait le guillemet)
        static string Q(string s) { s = s ?? ""; if (s.EndsWith("\\")) s += "."; return "\"" + s.Replace("\"", "") + "\""; }

        // Décompresse le paquet ; renvoie le dossier qui contient install.ps1
        string Extract(string tmp, int from, int to)
        {
            Report(from, "Décompression de RoadDeck");
            Directory.CreateDirectory(tmp);
            var root = Path.GetFullPath(tmp).TrimEnd('\\') + "\\";
            using (var s = OpenPackage())
            using (var zip = new ZipArchive(s, ZipArchiveMode.Read))
            {
                var ps = zip.Entries.Where(e => e.Name.Equals("install.ps1", StringComparison.OrdinalIgnoreCase)).OrderBy(e => e.FullName.Length).First();
                var prefix = ps.FullName.Substring(0, ps.FullName.Length - ps.Name.Length);
                var entries = zip.Entries.Where(e => e.FullName.StartsWith(prefix, StringComparison.Ordinal)).ToList();
                long total = Math.Max(1, entries.Sum(e => e.Length)), done = 0;
                int lastPct = -1;
                foreach (var e in entries)
                {
                    var rel = e.FullName.Substring(prefix.Length).Replace('/', '\\');
                    if (rel.Length == 0) continue;
                    var dst = Path.GetFullPath(Path.Combine(tmp, rel));
                    if (!dst.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("chemin invalide dans le paquet : " + e.FullName);
                    if (rel.EndsWith("\\")) { Directory.CreateDirectory(dst); continue; }
                    Directory.CreateDirectory(Path.GetDirectoryName(dst));
                    e.ExtractToFile(dst, true);
                    done += e.Length;
                    int pct = from + (int)((to - from) * done / total);
                    if (pct != lastPct) { lastPct = pct; Progress?.Invoke(pct, null); }
                }
            }
            return tmp;
        }

        // Arrêt de RoadDeck.exe lancé depuis le dossier d'installation : demande d'arrêt propre (le lanceur arrête son
        // serveur puis se ferme), sinon (lanceur 1.2.0 et avant) arrêt forcé : son serveur Node s'arrête avec lui.
        void StopRoadDeck()
        {
            var dir = o.Target.TrimEnd('\\') + "\\";
            foreach (var p in Process.GetProcessesByName("RoadDeck"))
            {
                try
                {
                    var exe = GameLocator.ImagePath(p.Id);
                    if (exe == null || !exe.StartsWith(dir, StringComparison.OrdinalIgnoreCase)) continue;
                    Report(-1, "Arrêt de RoadDeck");
                    StoppedRoadDeck = true;
                    bool asked = false;
                    try { using (var ev = EventWaitHandle.OpenExisting("Local\\RoadDeck.Launcher.Quit." + p.Id)) { ev.Set(); asked = true; } } catch { }
                    if (asked && p.WaitForExit(15000)) { Say("RoadDeck arrêté proprement (pid " + p.Id + ")"); continue; }
                    p.Kill();
                    p.WaitForExit(5000);
                    Say("RoadDeck arrêté (pid " + p.Id + ")");
                }
                catch (Exception e) { Say("Arrêt de RoadDeck impossible : " + e.Message); }
                finally { p.Dispose(); }
            }
        }

        static readonly Regex StepLine = new Regex(@"^\s*Étape (\d+)/(\d+) : (.+)$");

        int RunInstallScript(string pkg, string args, out string lastLine)
        {
            Report(42, "Installation");
            var ps = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe");
            var psi = new ProcessStartInfo(File.Exists(ps) ? ps : "powershell.exe", args)
            {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = pkg,
                RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
            };
            Say("powershell " + args);
            string last = null;
            using (var p = new Process { StartInfo = psi })
            {
                p.OutputDataReceived += (s, e) =>
                {
                    if (string.IsNullOrWhiteSpace(e.Data)) return;
                    var m = StepLine.Match(e.Data);
                    if (m.Success)
                    {
                        int n = int.Parse(m.Groups[1].Value), t = Math.Max(1, int.Parse(m.Groups[2].Value));
                        var label = m.Groups[3].Value.Trim();
                        Report(42 + 56 * (n - 1) / t, char.ToUpper(label[0]) + label.Substring(1));
                    }
                    else { Say(e.Data); last = e.Data.Trim(); }
                };
                p.ErrorDataReceived += (s, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) { Say(e.Data); last = e.Data.Trim(); } };
                p.Start();
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                p.WaitForExit();
                p.WaitForExit(); // fin des lectures asynchrones
                lastLine = last;
                Say("install.ps1 : code " + p.ExitCode);
                return p.ExitCode;
            }
        }

        // Ouvre RoadDeck (fenêtre du lanceur) depuis le dossier d'installation
        public void LaunchApp()
        {
            try
            {
                var exe = Path.Combine(o.Target, "RoadDeck.exe");
                if (!File.Exists(exe)) exe = Path.Combine(o.Target, "RoadDeck.bat");
                var args = exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? o.LauncherArgs ?? "" : "";
                Process.Start(new ProcessStartInfo(exe, args) { WorkingDirectory = o.Target, UseShellExecute = true });
                Say("RoadDeck ouvert : " + exe + (args.Length > 0 ? " " + args : ""));
            }
            catch (Exception e) { Say("Ouverture de RoadDeck impossible : " + e.Message); }
        }
    }
}
