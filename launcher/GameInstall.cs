// Détection d'Euro Truck Simulator 2 et installation des fichiers RoadDeck dans le jeu (même logique que
// packaging\install.ps1) :
//   <jeu>\bin\win_x64\plugins\roaddeck_telemetry.dll        télémétrie (indispensable)
//   <jeu>\bin\win_x64\plugins\roaddeck_screen.dll (+ .ini)  écran GPS de la cabine
//   Documents\Euro Truck Simulator 2\mod\RoadDeck_Screen.scs  mod de l'écran GPS (à activer dans le jeu)
// Sources : <RoadDeck>\jeu\... (version publiée) ou les sorties de compilation du dépôt (plugin\build, mod-screen\...).
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace RoadDeck.Launcher
{
    enum PartState { Missing, Installed, Outdated, NoSource }

    sealed class GameInstall
    {
        readonly Options opt;
        readonly Settings settings;
        public string GameDir { get; private set; }
        public string DocumentsDir { get; private set; }

        public GameInstall(Options opt, Settings settings)
        {
            this.opt = opt;
            this.settings = settings;
            Refresh();
        }

        public static bool IsGameDir(string d) => GameLocator.IsGameDir(d);

        public void Refresh()
        {
            DocumentsDir = opt.DocumentsDir ?? GameLocator.DefaultDocumentsDir();
            if (opt.GameDir != null) { GameDir = IsGameDir(opt.GameDir) ? Path.GetFullPath(opt.GameDir) : null; return; }
            var saved = settings.Get("gameDir");
            GameDir = IsGameDir(saved) ? saved : FindGame();
        }

        public void SetGameDir(string d)
        {
            if (!IsGameDir(d)) return;
            settings.Set("gameDir", d);
            if (opt.GameDir != null) opt.GameDir = d;
            GameDir = Path.GetFullPath(d);
        }

        public static bool GameRunning() => GameLocator.GameRunningIn(null);

        // le jeu tourne-t-il depuis ce dossier ? (chemin illisible : on suppose que oui)
        public static bool GameRunningIn(string dir) => GameLocator.GameRunningIn(dir);

        // journal du jeu, bibliothèques Steam, clé de désinstallation, emplacements courants (GameLocator.cs)
        string FindGame() => GameLocator.Find(DocumentsDir);

        // ------------------------------------------------------------------ fichiers
        sealed class Item { public string Src, Dst; public bool Optional; }

        string Src(string packaged, string dev)
        {
            var p = Path.Combine(opt.Root, packaged);
            if (File.Exists(p)) return p;
            p = Path.Combine(opt.Root, dev);
            return File.Exists(p) ? p : null;
        }

        string PluginsDir => GameDir == null ? null : Path.Combine(GameDir, "bin", "win_x64", "plugins");

        Item[] Telemetry() => new[] {
            new Item { Src = Src(@"jeu\plugins\roaddeck_telemetry.dll", @"plugin\build\roaddeck_telemetry.dll"), Dst = PluginsDir == null ? null : Path.Combine(PluginsDir, "roaddeck_telemetry.dll") } };

        Item[] Screen() => new[] {
            new Item { Src = Src(@"jeu\plugins\roaddeck_screen.dll", @"mod-screen\plugin\build\roaddeck_screen.dll"), Dst = PluginsDir == null ? null : Path.Combine(PluginsDir, "roaddeck_screen.dll") },
            new Item { Src = Src(@"jeu\mod\RoadDeck_Screen.scs", @"mod-screen\build\RoadDeck_Screen.scs"), Dst = Path.Combine(DocumentsDir, "mod", "RoadDeck_Screen.scs") },
            new Item { Src = Src(@"jeu\plugins\roaddeck_screen.ini", @"mod-screen\plugin\roaddeck_screen.ini"), Dst = PluginsDir == null ? null : Path.Combine(PluginsDir, "roaddeck_screen.ini"), Optional = true } };

        static string Hash(string f)
        {
            using (var sha = SHA256.Create())
            using (var s = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                return Convert.ToBase64String(sha.ComputeHash(s));
        }

        static PartState StateOf(IEnumerable<Item> items)
        {
            var req = items.Where(i => !i.Optional).ToArray();
            if (req.Any(i => i.Src == null)) return PartState.NoSource;
            if (req.Any(i => i.Dst == null)) return PartState.Missing;
            int present = 0, same = 0;
            foreach (var i in req)
            {
                if (!File.Exists(i.Dst)) continue;
                present++;
                try { if (Hash(i.Src) == Hash(i.Dst)) same++; } catch { }
            }
            if (present == 0) return PartState.Missing;
            return same == req.Length ? PartState.Installed : PartState.Outdated;
        }

        public PartState TelemetryState => StateOf(Telemetry());
        public PartState ScreenState => StateOf(Screen());

        // Copie tout ce qui manque ou diffère. Renvoie un message d'erreur, ou null si tout va bien.
        public string Install(out List<string> copied)
        {
            copied = new List<string>();
            if (GameDir == null) return "Dossier du jeu introuvable : indiquez-le avec « Choisir… ».";
            if (GameRunningIn(GameDir)) return "Euro Truck Simulator 2 est lancé : fermez le jeu (les plugins sont verrouillés), puis réessayez.";
            try
            {
                foreach (var i in Telemetry().Concat(Screen()))
                {
                    if (i.Src == null) { if (i.Optional) continue; return "Fichier d'installation introuvable dans le dossier de RoadDeck (" + Path.GetFileName(i.Dst ?? "") + ")."; }
                    if (i.Optional && File.Exists(i.Dst)) continue; // réglages de l'écran GPS : jamais écrasés
                    if (File.Exists(i.Dst) && Hash(i.Src) == Hash(i.Dst)) continue;
                    Directory.CreateDirectory(Path.GetDirectoryName(i.Dst));
                    File.Copy(i.Src, i.Dst, true);
                    copied.Add(i.Dst);
                }
            }
            catch (UnauthorizedAccessException)
            {
                return "Accès refusé au dossier du jeu. Fermez le jeu, puis réessayez ou relancez RoadDeck-Setup.exe.";
            }
            catch (Exception e) { return "Copie impossible : " + e.Message; }
            RecordInManifest(copied);
            return null;
        }

        // install.json (créé par RoadDeck-Setup.exe ou Installer.bat) : ajoute les fichiers copiés pour que Desinstaller.bat les retire
        void RecordInManifest(List<string> files)
        {
            var mf = Path.Combine(opt.Root, "install.json");
            if (!File.Exists(mf) || files.Count == 0) return;
            try
            {
                var js = new JavaScriptSerializer();
                var m = js.Deserialize<Dictionary<string, object>>(File.ReadAllText(mf, Encoding.UTF8));
                var list = new List<string>();
                if (m.TryGetValue("files", out var f) && f is IEnumerable e) foreach (var x in e) if (x is string s) list.Add(s);
                foreach (var x in files) if (!list.Contains(x, StringComparer.OrdinalIgnoreCase)) list.Add(x);
                m["files"] = list;
                m["game"] = GameDir;
                File.WriteAllText(mf, js.Serialize(m), new UTF8Encoding(true));
            }
            catch { }
        }
    }
}
