// Mise à jour automatique de RoadDeck par le lanceur (règles : UpdateRules.cs ; côté serveur : server/autoinstall.js).
//
// Pourquoi le lanceur ? L'installeur arrête RoadDeck (lanceur et serveur) pendant la mise à jour puis le relance :
// seul le lanceur, qui démarre et arrête le serveur, peut lancer l'installeur au bon moment, savoir si le jeu tourne
// (processus Windows) et constater le résultat au redémarrage. Le serveur, lui, sait qu'une version est publiée
// (/api/info -> update.setup) et transmet le clic « Installer maintenant » de l'appli.
//
// Parcours :
//   1. le serveur signale la version x.y.z avec son installeur RoadDeck-Setup-x.y.z.exe et son .sha256 ;
//   2. le lanceur télécharge les deux dans %LOCALAPPDATA%\RoadDeck\updates (adresses de la release GitHub seulement,
//      redirections vérifiées une à une) ; empreinte différente : fichier supprimé, rien n'est lancé ;
//   3. jeu fermé (depuis 30 s au moins) et installation automatique activée (défaut) ou demandée : le lanceur note
//      l'essai (maj.json), puis lance RoadDeck-Setup-x.y.z.exe /silencieux avec les choix de install.json ;
//      l'installeur arrête RoadDeck (événement Quit.<pid>), met à jour, puis relance RoadDeck.exe --tray ;
//   4. au redémarrage, la nouvelle version voit l'essai en attente : bulle « RoadDeck mis à jour en x.y.z ».
// Jamais pendant que le jeu tourne. Anti-boucle : un essai automatique raté de la même version n'est pas refait avant
// 24 h. Installation depuis les sources (dépôt git, sans install.json) : rien de tout cela (UpdateRules.SourcesReason).
//
// Fichiers du dossier des mises à jour (Dir) :
//   RoadDeck-Setup-x.y.z.exe (+ .sha256)  installeur vérifié ; RoadDeck-Setup-x.y.z.log : journal de l'installation
//   maj.json           essais (version -> date) et installation en attente de confirmation (lanceur seulement)
//   etat.json          état publié pour le serveur (server/autoinstall.js)
//   installer.demande  « Installer maintenant » venant de l'appli ; auto.demande : réglage venant de l'appli
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace RoadDeck.Launcher
{
    sealed class AutoUpdater
    {
        readonly Options opt;
        readonly Settings settings;
        readonly Action<Action> post;              // exécute sur le fil de l'interface
        readonly UpdateDownloader downloader;
        readonly JavaScriptSerializer js = new JavaScriptSerializer();

        public string Dir { get; }
        public bool Managed { get; }
        public string SourcesReason { get; }
        public string CurrentVersion { get; }

        // ce que dit le serveur
        string version, setupUrl, shaUrl, setupName;
        // état local
        string readyFile;                          // installeur téléchargé et vérifié pour « version »
        bool downloading, installing, manual, checkingFile;
        int progress = -1;
        DateTime nextDownloadAt = DateTime.MinValue;
        string error;                              // dernier échec (téléchargement ou installation)
        bool gameRunning;
        DateTime gameLastSeen = DateTime.MinValue, gameCheckedAt = DateTime.MinValue, publishedAt = DateTime.MinValue;
        string lastPublished;
        // maj.json
        readonly Dictionary<string, DateTime> attempts = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
        string pendingVersion; DateTime pendingAt;
        bool checkPending;                         // essai en attente au démarrage, à vérifier

        public event Action Changed;               // menu de l'icône à rafraîchir
        public event Action<string> Notify;        // bulle discrète de l'icône

        public AutoUpdater(Options opt, Settings settings, Action<Action> post)
        {
            this.opt = opt;
            this.settings = settings;
            this.post = post;
            downloader = new UpdateDownloader(string.IsNullOrEmpty(opt.UpdateTestRelease) ? null : UpdateDownloader.LocalRelease(opt.UpdateTestRelease));
            Dir = !string.IsNullOrEmpty(opt.UpdatesDir) ? Path.GetFullPath(opt.UpdatesDir)
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RoadDeck", opt.Port == 8080 ? "updates" : "updates-" + opt.Port);
            CurrentVersion = UpdateRules.InstalledVersion(opt.Root);
            SourcesReason = UpdateRules.SourcesReason(opt.Root);
            Managed = SourcesReason == null && CurrentVersion != null;
            if (Managed) { LoadState(); checkPending = pendingVersion != null; }
        }

        // réglage « Installer les mises à jour automatiquement » (launcher.ini : autoUpdate, activé par défaut)
        public bool Auto
        {
            get => settings.Get("autoUpdate") != "0";
            set { settings.Set("autoUpdate", value ? "1" : "0"); Publish(true); Changed?.Invoke(); }
        }

        public bool Available => version != null && UpdateRules.CompareVersions(version, CurrentVersion) == 1;
        public string Version => version;
        public bool Ready => readyFile != null;
        public bool Installing => installing;
        public bool Downloading => downloading;
        public int Progress => progress;
        public bool GameRunning => gameRunning;
        public string Error => error;

        // ------------------------------------------------------------------ démarrage : résultat de la dernière installation
        // Essai en attente lu au démarrage (maj.json) : vérifié dès que l'installeur a rendu son verrou (il relance ce
        // lanceur juste avant de se fermer) ; bulle « RoadDeck mis à jour en x.y.z » si la version installée a changé.
        void CheckPreviousInstall()
        {
            if (SetupRunning())
            {
                installing = true;
                if (DateTime.UtcNow - pendingAt < TimeSpan.FromHours(2)) return; // installeur encore au travail
            }
            installing = false;
            checkPending = false;
            string notice = null;
            var v = pendingVersion;
            if (UpdateRules.CompareVersions(CurrentVersion, v) >= 0)
            {
                notice = "RoadDeck mis à jour en " + CurrentVersion;
                attempts.Remove(v);
                error = null;
                // l'installeur se ferme à peine : nettoyage un peu plus tard
                Task.Delay(5000).ContinueWith(_ => Cleanup(null));
            }
            else if (DateTime.UtcNow - pendingAt < TimeSpan.FromDays(2))
            {
                error = "La mise à jour " + v + " n'a pas pu être installée. Journal : " + LogFile(v);
            }
            pendingVersion = null;
            SaveState();
            Publish(true);
            Changed?.Invoke();
            if (notice != null) Notify?.Invoke(notice);
        }

        // l'installeur est-il en cours ? (verrou Local\RoadDeck.Setup de installer\Program.cs)
        static bool SetupRunning()
        {
            try { using (Mutex.OpenExisting("Local\\RoadDeck.Setup")) return true; }
            catch { return false; }
        }

        // ------------------------------------------------------------------ tic (fil de l'interface, chaque seconde)
        // update : champ « update » de /api/info (null si le serveur ne répond pas)
        public void Tick(Dictionary<string, object> update)
        {
            if (!Managed) return;
            var now = DateTime.UtcNow;
            if (checkPending) CheckPreviousInstall();
            if ((now - gameCheckedAt).TotalSeconds >= 3)
            {
                gameCheckedAt = now;
                // n'importe quel Euro Truck Simulator 2 lancé (--game-dir : seulement celui-là, pour les tests)
                gameRunning = GameLocator.GameRunningIn(opt.GameDir);
                if (gameRunning) gameLastSeen = now;
            }
            ReadRequests();
            if (update != null) ReadServer(update);

            var s = new UpdateSituation
            {
                Managed = Managed,
                Available = Available,
                Version = version,
                SetupKnown = setupUrl != null && shaUrl != null && setupName != null,
                Downloaded = readyFile != null,
                Downloading = downloading || checkingFile,
                NextDownloadAt = nextDownloadAt,
                Installing = installing,
                GameRunning = gameRunning,
                GameLastSeen = gameLastSeen,
                Auto = Auto,
                Manual = manual,
                LastAttempt = version != null && attempts.TryGetValue(version, out var at) ? at : (DateTime?)null,
                Now = now,
            };
            switch (UpdateRules.Decide(s, out _))
            {
                case UpdateStep.Telecharger: StartDownload(); break;
                case UpdateStep.Installer: Install(); break;
            }
            Publish(false);
        }

        void ReadServer(Dictionary<string, object> u)
        {
            string v = null, url = null, sha = null, name = null;
            if (u.TryGetValue("available", out var a) && a is bool av && av && u.TryGetValue("latest", out var l) && l is string lv)
            {
                v = lv;
                if (u.TryGetValue("setup", out var so) && so is Dictionary<string, object> st)
                {
                    url = st.TryGetValue("url", out var x) ? x as string : null;
                    sha = st.TryGetValue("sha256Url", out var y) ? y as string : null;
                    name = st.TryGetValue("name", out var z) ? z as string : null;
                    // seulement RoadDeck-Setup-<version>.exe, depuis la release GitHub
                    if (name == null || !name.Equals(UpdateRules.SetupName(v), StringComparison.OrdinalIgnoreCase) || !UpdateRules.IsReleaseUrl(url) || !UpdateRules.IsReleaseUrl(sha)) url = sha = name = null;
                }
            }
            if (!string.Equals(v, version, StringComparison.OrdinalIgnoreCase))
            {
                // nouvelle version (ou plus rien) : on repart de zéro pour celle-ci
                version = v;
                readyFile = null;
                error = null;
                nextDownloadAt = DateTime.MinValue;
                progress = -1;
                if (v == null) manual = false;
                Changed?.Invoke();
            }
            setupUrl = url; shaUrl = sha; setupName = name;
            // installeur déjà téléchargé et vérifié lors d'un démarrage précédent ?
            if (version != null && name != null && readyFile == null && !downloading && !checkingFile && File.Exists(Path.Combine(Dir, name)))
            {
                checkingFile = true;
                var f = Path.Combine(Dir, name);
                Task.Run(() =>
                {
                    string hex = null;
                    try { hex = UpdateRules.ParseSha256(File.ReadAllText(f + ".sha256"), name); } catch { }
                    bool okFile = UpdateRules.HashMatches(f, hex);
                    post(() =>
                    {
                        checkingFile = false;
                        if (okFile && name.Equals(setupName, StringComparison.OrdinalIgnoreCase)) { readyFile = f; Changed?.Invoke(); }
                        else { try { File.Delete(f); File.Delete(f + ".sha256"); } catch { } }
                    });
                });
            }
        }

        // demandes de l'appli (server/autoinstall.js)
        void ReadRequests()
        {
            var req = Path.Combine(Dir, "installer.demande");
            if (File.Exists(req))
            {
                try { File.Delete(req); } catch { }
                if (Available) { manual = true; error = null; Changed?.Invoke(); }
            }
            var auto = Path.Combine(Dir, "auto.demande");
            if (File.Exists(auto))
            {
                string t = null;
                try { t = File.ReadAllText(auto).Trim(); File.Delete(auto); } catch { }
                if (t == "oui") Auto = true; else if (t == "non") Auto = false;
            }
        }

        // ------------------------------------------------------------------ actions
        // « Installer la mise à jour x.y.z » (menu de l'icône)
        public void RequestInstall()
        {
            if (!Managed || !Available) return;
            manual = true;
            error = null;
            if (readyFile == null) nextDownloadAt = DateTime.MinValue; // téléchargement raté : on réessaie tout de suite
            Changed?.Invoke();
        }

        void StartDownload()
        {
            downloading = true;
            progress = 0;
            error = null;
            string url = setupUrl, sha = shaUrl, name = setupName, v = version;
            Changed?.Invoke();
            Task.Run(() =>
            {
                string file = null, err = null;
                try
                {
                    Directory.CreateDirectory(Dir);
                    Cleanup(name); // anciens installeurs
                    file = downloader.FetchVerified(url, sha, name, Dir, p => post(() => { progress = p; }));
                }
                catch (Exception e) { err = e.Message; }
                post(() =>
                {
                    downloading = false;
                    progress = -1;
                    if (!string.Equals(v, version, StringComparison.OrdinalIgnoreCase)) return; // version changée entre-temps
                    if (file != null) readyFile = file;
                    else
                    {
                        error = "Téléchargement de la mise à jour " + v + " impossible : " + err;
                        nextDownloadAt = DateTime.UtcNow + UpdateRules.DownloadRetry;
                        manual = false;
                    }
                    Publish(true);
                    Changed?.Invoke();
                });
            });
        }

        string LogFile(string v) => Path.Combine(Dir, "RoadDeck-Setup-" + v + ".log");

        void Install()
        {
            var v = version;
            var file = readyFile;
            // dernière vérification juste avant de lancer
            string hex = null;
            try { hex = UpdateRules.ParseSha256(File.ReadAllText(file + ".sha256"), Path.GetFileName(file)); } catch { }
            if (!UpdateRules.HashMatches(file, hex))
            {
                readyFile = null;
                try { File.Delete(file); } catch { }
                error = "Installeur modifié depuis son téléchargement : supprimé, nouveau téléchargement.";
                return;
            }
            var m = InstallManifest.Read(opt.Root) ?? new InstallManifest();
            var plan = new SetupPlan
            {
                Target = opt.Root,
                Game = opt.GameDir ?? (GameLocator.IsGameDir(m.Game) ? m.Game : null),
                Documents = opt.DocumentsDir ?? m.Documents,
                Screen = m.Screen,
                Log = LogFile(v),
                LauncherArgs = UpdateRules.RelaunchArguments(Environment.GetCommandLineArgs().Skip(1)),
                Extra = opt.UpdateSetupArgs,
            };
            var args = UpdateRules.SetupArguments(plan);
            // essai noté AVANT de lancer : si l'installeur arrête RoadDeck puis échoue, la prochaine version du lanceur
            // le voit (CheckPreviousInstall) et l'anti-boucle s'applique
            attempts[v] = DateTime.UtcNow;
            pendingVersion = v; pendingAt = DateTime.UtcNow;
            SaveState();
            bool wasManual = manual;
            manual = false;
            installing = true;
            error = null;
            Publish(true);
            Changed?.Invoke();
            Process p;
            try
            {
                p = Process.Start(new ProcessStartInfo(file, args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Dir });
            }
            catch (Exception e)
            {
                installing = false;
                pendingVersion = null;
                SaveState();
                error = "Lancement de l'installeur impossible : " + e.Message;
                Publish(true);
                Changed?.Invoke();
                return;
            }
            // en temps normal l'installeur arrête ce lanceur : on ne voit sa fin que s'il s'arrête avant (jeu lancé...)
            Task.Run(() =>
            {
                int code;
                try { p.WaitForExit(); code = p.ExitCode; } catch { code = 1; }
                post(() => SetupExited(v, code, wasManual));
            });
        }

        void SetupExited(string v, int code, bool wasManual)
        {
            installing = false;
            pendingVersion = null;
            if (code == 0) error = "Mise à jour " + v + " installée : redémarrez RoadDeck.";
            else if (code == 3)
            {
                attempts.Remove(v); // rien n'a été touché : on réessaiera à la fermeture du jeu
                gameLastSeen = DateTime.UtcNow;
                manual = wasManual;
                error = null;
            }
            else
            {
                error = UpdateRules.SetupExitMessage(code) + " Journal : " + LogFile(v);
                if (wasManual) Notify?.Invoke(UpdateRules.SetupExitMessage(code));
            }
            SaveState();
            Publish(true);
            Changed?.Invoke();
        }

        // supprime les installeurs téléchargés (sauf keep) ; les journaux restent (les 3 derniers)
        void Cleanup(string keep)
        {
            try
            {
                if (!Directory.Exists(Dir)) return;
                foreach (var f in Directory.GetFiles(Dir, "RoadDeck-Setup-*"))
                {
                    var n = Path.GetFileName(f);
                    if (n.EndsWith(".log", StringComparison.OrdinalIgnoreCase)) continue;
                    if (keep != null && (n.Equals(keep, StringComparison.OrdinalIgnoreCase) || n.Equals(keep + ".sha256", StringComparison.OrdinalIgnoreCase))) continue;
                    try { File.Delete(f); } catch { }
                }
                foreach (var f in Directory.GetFiles(Dir, "RoadDeck-Setup-*.log").OrderByDescending(File.GetLastWriteTimeUtc).Skip(3))
                    try { File.Delete(f); } catch { }
            }
            catch { }
        }

        // ------------------------------------------------------------------ état
        public string Phase()
        {
            if (installing) return "installing";
            if (downloading || checkingFile) return "downloading";
            if (!Available) return "idle";
            if (readyFile == null) return error != null ? "failed" : "idle";
            if (error != null) return "failed";
            bool want = manual || (Auto && UpdateRules.AutoAttemptAllowed(attempts.TryGetValue(version, out var at) ? at : (DateTime?)null, DateTime.UtcNow));
            if (want && (gameRunning || DateTime.UtcNow - gameLastSeen < UpdateRules.GameGrace)) return "waiting-game";
            return "ready";
        }

        // etat.json pour le serveur : à chaque changement, et toutes les 10 s (le serveur considère le lanceur arrêté au-delà de 30 s)
        void Publish(bool force)
        {
            if (!Managed) return;
            var o = new Dictionary<string, object>
            {
                ["pid"] = Process.GetCurrentProcess().Id,
                ["version"] = CurrentVersion,
                ["auto"] = Auto,
                ["phase"] = Phase(),
                ["target"] = version,
                ["progress"] = progress >= 0 ? (object)progress : null,
                ["error"] = error,
                ["gameRunning"] = gameRunning,
            };
            var key = js.Serialize(o);
            var now = DateTime.UtcNow;
            if (!force && key == lastPublished && (now - publishedAt).TotalSeconds < 10) return;
            o["at"] = now.ToString("o");
            try
            {
                Directory.CreateDirectory(Dir);
                var f = Path.Combine(Dir, "etat.json");
                File.WriteAllText(f + ".tmp", js.Serialize(o), new UTF8Encoding(false));
                if (File.Exists(f)) File.Replace(f + ".tmp", f, null); else File.Move(f + ".tmp", f);
                lastPublished = key;
                publishedAt = now;
            }
            catch { }
        }

        void LoadState()
        {
            try
            {
                var m = js.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(Dir, "maj.json"), Encoding.UTF8));
                if (m.TryGetValue("attempts", out var a) && a is Dictionary<string, object> d)
                    foreach (var kv in d) if (kv.Value is string s && DateTime.TryParse(s, null, System.Globalization.DateTimeStyles.RoundtripKind, out var t)) attempts[kv.Key] = t.ToUniversalTime();
                if (m.TryGetValue("pending", out var p) && p is Dictionary<string, object> pd && pd.TryGetValue("version", out var pv) && pv is string pvs)
                {
                    pendingVersion = pvs;
                    pendingAt = pd.TryGetValue("at", out var pa) && pa is string pas && DateTime.TryParse(pas, null, System.Globalization.DateTimeStyles.RoundtripKind, out var pt) ? pt.ToUniversalTime() : DateTime.UtcNow;
                }
            }
            catch { }
        }

        void SaveState()
        {
            try
            {
                Directory.CreateDirectory(Dir);
                // essais de plus de 30 jours oubliés
                var o = new Dictionary<string, object>
                {
                    ["attempts"] = attempts.Where(kv => DateTime.UtcNow - kv.Value < TimeSpan.FromDays(30)).ToDictionary(kv => kv.Key, kv => (object)kv.Value.ToString("o")),
                    ["pending"] = pendingVersion == null ? null : new Dictionary<string, object> { ["version"] = pendingVersion, ["at"] = pendingAt.ToString("o") },
                };
                var f = Path.Combine(Dir, "maj.json");
                File.WriteAllText(f + ".tmp", js.Serialize(o), new UTF8Encoding(false));
                if (File.Exists(f)) File.Replace(f + ".tmp", f, null); else File.Move(f + ".tmp", f);
            }
            catch { }
        }
    }
}
