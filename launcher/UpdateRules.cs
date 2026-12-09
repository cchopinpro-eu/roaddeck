// Règles de la mise à jour automatique, sans interface (testées par launcher\tests : dotnet run --project launcher\tests) :
//   - adresses de téléchargement acceptées (release GitHub de RoadDeck, puis redirections vers le stockage de GitHub) ;
//   - empreinte SHA-256 (fichier .sha256 de la release : « <64 hexa>  RoadDeck-Setup-x.y.z.exe ») ;
//   - version installée, installation depuis les sources (jamais mise à jour automatiquement) ;
//   - décision : télécharger, attendre la fermeture du jeu, installer, ou rien (anti-boucle : 24 h entre deux essais
//     automatiques de la même version) ;
//   - ligne de commande de RoadDeck-Setup.exe (mode silencieux, choix de install.json gardés) ;
//   - téléchargement en suivant les redirections une à une (chaque adresse vérifiée avant d'être ouverte).
// La partie « vivante » (minuteries, fichiers d'état, lancement de l'installeur) est dans AutoUpdater.cs.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace RoadDeck.Launcher
{
    enum UpdateStep { Rien, Telecharger, AttendreJeu, Installer }

    // Ce que le lanceur sait à un instant donné (UpdateRules.Decide)
    sealed class UpdateSituation
    {
        public bool Managed = true;          // version installée (pas les sources)
        public bool Available;               // version publiée plus récente que la version installée
        public string Version;               // version publiée
        public bool SetupKnown;              // installeur et .sha256 de cette version connus (adresses acceptées)
        public bool Downloaded;              // installeur téléchargé et SHA-256 vérifié
        public bool Downloading;
        public DateTime NextDownloadAt = DateTime.MinValue; // après un échec de téléchargement
        public bool Installing;
        public bool GameRunning;
        public DateTime GameLastSeen = DateTime.MinValue;   // dernière fois que le jeu a été vu lancé
        public bool Auto = true;             // réglage « Installer les mises à jour automatiquement »
        public bool Manual;                  // « Installer maintenant » (appli ou menu de l'icône)
        public DateTime? LastAttempt;        // dernier essai d'installation de cette version
        public DateTime Now = DateTime.UtcNow;
    }

    // Choix de l'installation actuelle (install.json, écrit par packaging\install.ps1)
    sealed class InstallManifest
    {
        public string Game, Documents, Destination;
        public bool Screen = true;

        public static InstallManifest Read(string root)
        {
            try
            {
                var m = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(root, "install.json"), Encoding.UTF8));
                if (m == null) return null;
                var r = new InstallManifest
                {
                    Game = m.TryGetValue("game", out var g) ? g as string : null,
                    Documents = m.TryGetValue("documents", out var d) ? d as string : null,
                    Destination = m.TryGetValue("destination", out var t) ? t as string : null,
                };
                // écran GPS de la cabine : installé la dernière fois (roaddeck_screen.dll dans la liste des fichiers)
                if (m.TryGetValue("files", out var f) && f is IEnumerable e)
                    r.Screen = e.OfType<string>().Any(x => x.EndsWith("\\roaddeck_screen.dll", StringComparison.OrdinalIgnoreCase));
                return r;
            }
            catch { return null; }
        }
    }

    // Ligne de commande de RoadDeck-Setup.exe pour une mise à jour silencieuse
    sealed class SetupPlan
    {
        public string Target, Game, Documents, Log, LauncherArgs, Extra;
        public bool Screen = true;
    }

    static class UpdateRules
    {
        public const string Repo = "cchopinpro-eu/roaddeck";
        public static readonly TimeSpan RetryDelay = TimeSpan.FromHours(24);       // anti-boucle
        public static readonly TimeSpan GameGrace = TimeSpan.FromSeconds(30);      // jeu fermé depuis peu : on attend encore
        public static readonly TimeSpan DownloadRetry = TimeSpan.FromMinutes(30);  // après un téléchargement raté
        public const long MaxSetupBytes = 400L * 1024 * 1024;
        // stockage des fichiers de release vers lequel github.com redirige
        static readonly string[] StorageHosts = { "objects.githubusercontent.com", "release-assets.githubusercontent.com" };

        // ------------------------------------------------------------------ adresses
        // https://github.com/cchopinpro-eu/roaddeck/releases/download/<étiquette>/<fichier>, rien d'autre
        public static bool IsReleaseUrl(string url)
        {
            if (!TryHttps(url, out var u) || !u.Host.Equals("github.com", StringComparison.OrdinalIgnoreCase)) return false;
            var p = u.AbsolutePath.Split('/');
            var repo = Repo.Split('/');
            return p.Length == 7 && p[0] == "" && p[1].Equals(repo[0], StringComparison.OrdinalIgnoreCase) && p[2].Equals(repo[1], StringComparison.OrdinalIgnoreCase)
                && p[3] == "releases" && p[4] == "download" && p[5].Length > 0 && p[6].Length > 0 && string.IsNullOrEmpty(u.Query);
        }

        // adresse acceptée à une étape du téléchargement : la première doit être celle de la release, les suivantes
        // (redirections) la release ou le stockage de GitHub
        public static bool IsAllowedHop(string url, bool first)
        {
            if (IsReleaseUrl(url)) return true;
            if (first || !TryHttps(url, out var u)) return false;
            return StorageHosts.Any(h => u.Host.Equals(h, StringComparison.OrdinalIgnoreCase));
        }

        static bool TryHttps(string url, out Uri u)
        {
            u = null;
            if (string.IsNullOrEmpty(url) || url.Length > 4096) return false;
            if (!Uri.TryCreate(url, UriKind.Absolute, out u)) return false;
            if (u.Scheme != Uri.UriSchemeHttps || !u.IsDefaultPort || !string.IsNullOrEmpty(u.UserInfo)) return false;
            // pas de « .. », de barre oblique inverse ni de séparateur encodé dans l'hôte et le chemin (l'adresse doit être
            // lue telle quelle). Les paramètres ne sont pas concernés : le stockage de GitHub y met des valeurs encodées
            // (rsct=application%2Foctet-stream), et ils ne changent pas le fichier servi.
            var raw = url.Substring(url.IndexOf("//", StringComparison.Ordinal) + 2);
            var cut = raw.IndexOfAny(new[] { '?', '#' });
            if (cut >= 0) raw = raw.Substring(0, cut);
            if (raw.Contains("..") || raw.Contains("\\") || Regex.IsMatch(raw, "%(2e|2f|5c)", RegexOptions.IgnoreCase)) return false;
            return true;
        }

        // nom de fichier attendu pour la version : RoadDeck-Setup-x.y.z.exe (rien d'exotique dans la version)
        public static string SetupName(string version) =>
            !string.IsNullOrEmpty(version) && Regex.IsMatch(version, @"^[0-9A-Za-z.+-]{1,40}$") && !version.Contains("..") ? "RoadDeck-Setup-" + version + ".exe" : null;

        // ------------------------------------------------------------------ SHA-256
        // « <64 hexa>  <nom> » (sha256sum, tools\release.ps1) ou « <64 hexa> » seul ; le nom, s'il y est, doit être le bon
        public static string ParseSha256(string text, string fileName)
        {
            if (string.IsNullOrEmpty(text)) return null;
            var line = text.Replace("﻿", "").Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries).Select(l => l.Trim()).FirstOrDefault(l => l.Length > 0);
            if (line == null) return null;
            var m = Regex.Match(line, @"^([0-9a-fA-F]{64})(?:\s+\*?(.+))?$");
            if (!m.Success) return null;
            if (m.Groups[2].Success && fileName != null && !m.Groups[2].Value.Trim().Equals(fileName, StringComparison.OrdinalIgnoreCase)) return null;
            return m.Groups[1].Value.ToLowerInvariant();
        }

        public static string Sha256Of(string file)
        {
            using (var sha = SHA256.Create())
            using (var s = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read))
                return string.Concat(sha.ComputeHash(s).Select(b => b.ToString("x2")));
        }

        public static bool HashMatches(string file, string hex)
        {
            if (string.IsNullOrEmpty(hex) || !File.Exists(file)) return false;
            try { return Sha256Of(file).Equals(hex, StringComparison.OrdinalIgnoreCase); } catch { return false; }
        }

        // ------------------------------------------------------------------ versions
        // -1, 0, 1 ; int.MinValue si l'une est illisible (même règle que server/updates.js, préversions simplifiées)
        public static int CompareVersions(string a, string b)
        {
            var x = Parse(a); var y = Parse(b);
            if (x == null || y == null) return int.MinValue;
            for (int i = 0; i < 3; i++) if (x.Item1[i] != y.Item1[i]) return x.Item1[i] < y.Item1[i] ? -1 : 1;
            if (x.Item2 == y.Item2) return 0;
            if (x.Item2 == "") return 1;   // 1.3.0 > 1.3.0-beta
            if (y.Item2 == "") return -1;
            return Math.Sign(string.CompareOrdinal(x.Item2, y.Item2));
        }

        static Tuple<int[], string> Parse(string v)
        {
            var m = Regex.Match((v ?? "").Trim(), @"^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$", RegexOptions.IgnoreCase);
            if (!m.Success) return null;
            int N(int g) => m.Groups[g].Success ? int.Parse(m.Groups[g].Value, CultureInfo.InvariantCulture) : 0;
            return Tuple.Create(new[] { N(1), N(2), N(3) }, m.Groups[4].Success ? m.Groups[4].Value : "");
        }

        // version installée : VERSION.txt du paquet (« 1.4.0 (abc1234) »), sinon server\package.json
        public static string InstalledVersion(string root)
        {
            try
            {
                var t = File.ReadAllText(Path.Combine(root, "VERSION.txt")).Trim();
                var w = t.Split(new[] { ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
                if (Parse(w) != null) return w;
            }
            catch { }
            try
            {
                var m = Regex.Match(File.ReadAllText(Path.Combine(root, "server", "package.json")), "\"version\"\\s*:\\s*\"([^\"]+)\"");
                if (m.Success) return m.Groups[1].Value;
            }
            catch { }
            return null;
        }

        // ------------------------------------------------------------------ installation depuis les sources
        // null si RoadDeck est une version installée (RoadDeck-Setup.exe ou Installer.bat) ; sinon la raison. Un dossier
        // de développement (dépôt git, sources du lanceur, pas de install.json) n'est JAMAIS mis à jour automatiquement.
        public static string SourcesReason(string root)
        {
            if (string.IsNullOrEmpty(root) || !Directory.Exists(root)) return "dossier de RoadDeck introuvable";
            if (Directory.Exists(Path.Combine(root, ".git")) || File.Exists(Path.Combine(root, ".git"))) return "dépôt git (sources)";
            if (File.Exists(Path.Combine(root, "launcher", "RoadDeck.Launcher.csproj"))) return "sources du lanceur présentes";
            if (!File.Exists(Path.Combine(root, "install.json"))) return "pas de install.json (lancé depuis les sources)";
            var m = InstallManifest.Read(root);
            if (m == null) return "install.json illisible";
            if (!string.IsNullOrEmpty(m.Destination) && !SamePath(m.Destination, root)) return "install.json d'un autre dossier";
            return null;
        }

        public static bool SamePath(string a, string b)
        {
            try { return Path.GetFullPath(a).TrimEnd('\\').Equals(Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase); }
            catch { return false; }
        }

        // ------------------------------------------------------------------ décision
        // essai automatique permis : jamais essayé, ou dernier essai il y a au moins 24 h
        public static bool AutoAttemptAllowed(DateTime? lastAttempt, DateTime now) => lastAttempt == null || now - lastAttempt.Value >= RetryDelay;

        public static UpdateStep Decide(UpdateSituation s, out string why)
        {
            if (!s.Managed) { why = "installation depuis les sources : mise à jour automatique désactivée"; return UpdateStep.Rien; }
            if (!s.Available || string.IsNullOrEmpty(s.Version)) { why = "aucune mise à jour"; return UpdateStep.Rien; }
            if (!s.SetupKnown) { why = "release sans installeur vérifiable"; return UpdateStep.Rien; }
            if (s.Installing) { why = "installation en cours"; return UpdateStep.Rien; }
            if (!s.Downloaded)
            {
                if (s.Downloading) { why = "téléchargement en cours"; return UpdateStep.Rien; }
                if (s.Now < s.NextDownloadAt) { why = "téléchargement à réessayer plus tard"; return UpdateStep.Rien; }
                why = "téléchargement de l'installeur"; return UpdateStep.Telecharger;
            }
            bool wanted = s.Manual || (s.Auto && AutoAttemptAllowed(s.LastAttempt, s.Now));
            if (!wanted) { why = s.Auto ? "déjà essayée il y a moins de 24 h" : "installation automatique désactivée"; return UpdateStep.Rien; }
            if (s.GameRunning) { why = "le jeu tourne : installation à sa fermeture"; return UpdateStep.AttendreJeu; }
            if (s.Now - s.GameLastSeen < GameGrace) { why = "jeu fermé à l'instant : courte attente"; return UpdateStep.AttendreJeu; }
            why = s.Manual ? "installation demandée" : "installation automatique";
            return UpdateStep.Installer;
        }

        // ------------------------------------------------------------------ ligne de commande
        // argument d'une ligne de commande Windows (règles de CommandLineToArgvW)
        public static string Quote(string arg)
        {
            arg = arg ?? "";
            if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
            var sb = new StringBuilder("\"");
            for (int i = 0; i < arg.Length; i++)
            {
                int bs = 0;
                while (i < arg.Length && arg[i] == '\\') { bs++; i++; }
                if (i == arg.Length) { sb.Append('\\', bs * 2); break; }
                if (arg[i] == '"') sb.Append('\\', bs * 2 + 1).Append('"');
                else sb.Append('\\', bs).Append(arg[i]);
            }
            return sb.Append('"').ToString();
        }

        // options du lanceur suivies d'une valeur (Program.cs)
        static readonly HashSet<string> WithValue = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "--port", "--https-port", "--root", "--game-dir", "--documents-dir", "--env", "--capture", "--capture-delay",
            "--updates-dir", "--maj-depot-test", "--maj-setup-args" };

        // arguments du lanceur relancé après la mise à jour : les mêmes (port, tests...), sans --install ni --capture,
        // et toujours --tray (RoadDeck revient près de l'horloge, sans fenêtre)
        public static string RelaunchArguments(IEnumerable<string> args)
        {
            var a = (args ?? Enumerable.Empty<string>()).ToArray();
            var keep = new List<string>();
            for (int i = 0; i < a.Length; i++)
            {
                var k = a[i] ?? "";
                bool hasValue = WithValue.Contains(k);
                var v = hasValue && i + 1 < a.Length ? a[++i] : null;
                if (k.Equals("--install", StringComparison.OrdinalIgnoreCase) || k.Equals("--tray", StringComparison.OrdinalIgnoreCase)) continue;
                if (k.Equals("--capture", StringComparison.OrdinalIgnoreCase) || k.Equals("--capture-delay", StringComparison.OrdinalIgnoreCase)) continue;
                keep.Add(Quote(k));
                if (hasValue) keep.Add(Quote(v ?? ""));
            }
            keep.Add("--tray");
            return string.Join(" ", keep);
        }

        // RoadDeck-Setup.exe /silencieux ... : mêmes dossiers, écran GPS selon la dernière installation, ni pare-feu ni voix
        // (déjà faits ou refusés : install.ps1 garde les règles existantes), raccourcis inchangés, démarrage avec le jeu
        // inchangé (pas de /lancement-auto), relance du lanceur avec ses arguments
        public static string SetupArguments(SetupPlan p)
        {
            var a = new List<string> { "/silencieux", Quote("/cible=" + p.Target) };
            if (!string.IsNullOrEmpty(p.Game)) a.Add(Quote("/jeu=" + p.Game));
            if (!string.IsNullOrEmpty(p.Documents)) a.Add(Quote("/documents=" + p.Documents));
            a.Add("/parefeu=non");
            a.Add("/voix=non");
            a.Add("/sans-raccourcis");
            if (!p.Screen) a.Add("/sans-ecran-gps");
            if (!string.IsNullOrEmpty(p.Log)) a.Add(Quote("/journal=" + p.Log));
            if (p.LauncherArgs != null) a.Add(Quote("/lanceur-args=" + p.LauncherArgs));
            var s = string.Join(" ", a);
            if (!string.IsNullOrEmpty(p.Extra)) s += " " + p.Extra.Trim();
            return s;
        }

        public static string SetupExitMessage(int code)
        {
            switch (code)
            {
                case 0: return null;
                case 2: return "Euro Truck Simulator 2 introuvable : relancez RoadDeck-Setup.exe à la main.";
                case 3: return "Le jeu a été lancé : la mise à jour s'installera à sa fermeture.";
                default: return "L'installation de la mise à jour a échoué (code " + code + ").";
            }
        }
    }

    // ------------------------------------------------------------------ téléchargement
    // Réponse d'une étape : 200 avec le contenu, ou redirection (Location)
    sealed class HttpHop : IDisposable
    {
        public int Status;
        public string Location;
        public Stream Body;
        public long Length = -1;
        public void Dispose() { Body?.Dispose(); }
    }

    sealed class UpdateDownloader
    {
        readonly Func<string, HttpHop> open;
        public UpdateDownloader(Func<string, HttpHop> open = null) { this.open = open ?? WebOpen; }

        // ouvre l'adresse en suivant au plus 5 redirections, chacune vérifiée AVANT d'être ouverte
        public HttpHop Open(string url)
        {
            string cur = url;
            for (int hop = 0; hop < 6; hop++)
            {
                if (!UpdateRules.IsAllowedHop(cur, hop == 0)) throw new InvalidDataException("adresse refusée : " + Short(cur));
                var r = open(cur);
                if (r.Status >= 300 && r.Status < 400)
                {
                    r.Dispose();
                    if (string.IsNullOrEmpty(r.Location)) throw new InvalidDataException("redirection sans adresse");
                    cur = new Uri(new Uri(cur), r.Location).AbsoluteUri;
                    continue;
                }
                if (r.Status != 200 || r.Body == null) { r.Dispose(); throw new IOException("réponse " + r.Status + " pour " + Short(cur)); }
                return r;
            }
            throw new InvalidDataException("trop de redirections");
        }

        static string Short(string u) => u == null ? "" : u.Length > 120 ? u.Substring(0, 120) + "…" : u;

        public string DownloadText(string url, int maxBytes = 4096)
        {
            using (var r = Open(url))
            using (var ms = new MemoryStream())
            {
                var buf = new byte[4096];
                int n;
                while ((n = r.Body.Read(buf, 0, buf.Length)) > 0)
                {
                    ms.Write(buf, 0, n);
                    if (ms.Length > maxBytes) throw new InvalidDataException("fichier trop grand");
                }
                return Encoding.UTF8.GetString(ms.ToArray());
            }
        }

        // Télécharge l'installeur dans <dir>\<name> et vérifie son SHA-256 avec le .sha256 de la release. Rien n'est gardé
        // si la vérification échoue (exception). Renvoie le chemin du fichier vérifié.
        public string FetchVerified(string setupUrl, string shaUrl, string name, string dir, Action<int> progress = null)
        {
            if (string.IsNullOrEmpty(name) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) throw new InvalidDataException("nom d'installeur invalide");
            if (!UpdateRules.IsReleaseUrl(setupUrl) || !UpdateRules.IsReleaseUrl(shaUrl)) throw new InvalidDataException("adresse refusée");
            var expected = UpdateRules.ParseSha256(DownloadText(shaUrl), name);
            if (expected == null) throw new InvalidDataException("fichier .sha256 illisible");
            Directory.CreateDirectory(dir);
            var dest = Path.Combine(dir, name);
            var part = dest + ".part";
            try
            {
                using (var r = Open(setupUrl))
                using (var f = new FileStream(part, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    if (r.Length > UpdateRules.MaxSetupBytes) throw new InvalidDataException("installeur trop grand");
                    var buf = new byte[81920];
                    long done = 0; int n, last = -1;
                    while ((n = r.Body.Read(buf, 0, buf.Length)) > 0)
                    {
                        f.Write(buf, 0, n);
                        done += n;
                        if (done > UpdateRules.MaxSetupBytes) throw new InvalidDataException("installeur trop grand");
                        if (r.Length > 0 && progress != null) { int pct = (int)(100 * done / r.Length); if (pct != last) { last = pct; progress(pct); } }
                    }
                }
                var got = UpdateRules.Sha256Of(part);
                if (!got.Equals(expected, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("empreinte SHA-256 différente de celle de la release : installeur refusé");
                if (File.Exists(dest)) File.Delete(dest);
                File.Move(part, dest);
                File.WriteAllText(dest + ".sha256", expected + "  " + name + "\r\n", Encoding.ASCII);
                return dest;
            }
            finally { try { if (File.Exists(part)) File.Delete(part); } catch { } }
        }

        // vraie requête HTTPS, sans suivre les redirections (Open s'en charge en vérifiant chaque adresse)
        public static HttpHop WebOpen(string url)
        {
            if (ServicePointManager.SecurityProtocol != SecurityProtocolType.SystemDefault) ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.AllowAutoRedirect = false;
            req.UserAgent = "RoadDeck-updater";
            req.Timeout = 30000;
            req.ReadWriteTimeout = 60000;
            HttpWebResponse res;
            try { res = (HttpWebResponse)req.GetResponse(); }
            catch (WebException e) when (e.Response is HttpWebResponse er) { res = er; }
            int code = (int)res.StatusCode;
            if (code >= 300 && code < 400) { var loc = res.Headers["Location"]; res.Close(); return new HttpHop { Status = code, Location = loc }; }
            if (code != 200) { res.Close(); return new HttpHop { Status = code }; }
            return new HttpHop { Status = 200, Body = new ResponseStream(res), Length = res.ContentLength };
        }

        // fausse release locale (tests de bout en bout, option --maj-depot-test) : les adresses sont vérifiées comme
        // d'habitude, puis github.com « redirige » vers objects.githubusercontent.com, qui sert le fichier du dossier
        public static Func<string, HttpHop> LocalRelease(string dir)
        {
            return url =>
            {
                var u = new Uri(url);
                var name = Uri.UnescapeDataString(u.Segments.Last());
                if (name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return new HttpHop { Status = 400 };
                if (u.Host.Equals("github.com", StringComparison.OrdinalIgnoreCase))
                    return new HttpHop { Status = 302, Location = "https://objects.githubusercontent.com/github-production-release-asset-test/" + Uri.EscapeDataString(name) };
                var f = Path.Combine(dir, name);
                if (!File.Exists(f)) return new HttpHop { Status = 404 };
                var s = File.OpenRead(f);
                return new HttpHop { Status = 200, Body = s, Length = s.Length };
            };
        }

        sealed class ResponseStream : Stream
        {
            readonly HttpWebResponse res; readonly Stream inner;
            public ResponseStream(HttpWebResponse r) { res = r; inner = r.GetResponseStream(); }
            public override int Read(byte[] b, int o, int c) => inner.Read(b, o, c);
            protected override void Dispose(bool d) { if (d) { inner.Dispose(); res.Close(); } base.Dispose(d); }
            public override bool CanRead => true; public override bool CanSeek => false; public override bool CanWrite => false;
            public override long Length => throw new NotSupportedException();
            public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
            public override void Flush() { }
            public override long Seek(long o, SeekOrigin s) => throw new NotSupportedException();
            public override void SetLength(long v) => throw new NotSupportedException();
            public override void Write(byte[] b, int o, int c) => throw new NotSupportedException();
        }
    }
}
