// RoadDeck.exe : lanceur Windows du serveur RoadDeck (zone de notification + fenêtre d'accueil).
//
//   RoadDeck.exe [--port 8080] [--https-port 8443] [--root <dossier de RoadDeck>] [--tray] [--no-start] [--install]
//                [--game-dir <dossier du jeu>] [--documents-dir <Documents\Euro Truck Simulator 2>]
//                [--env NOM=valeur]... [--capture <fichier.png> [--capture-delay 8]]
//                [--updates-dir <dossier>] [--maj-depot-test <dossier>] [--maj-setup-args "<arguments>"]
//
//   --tray            démarre dans la zone de notification, sans fenêtre (lancement avec Windows)
//   --no-start        n'allume pas le serveur au démarrage
//   --install         installe ou met à jour les fichiers RoadDeck dans le jeu au démarrage (comme le bouton)
//   --env             variable d'environnement passée au serveur Node (tests : ROADDECK_UDP_PORT, ROADDECK_MDNS_NAME...)
//   --capture         enregistre une image de la fenêtre après --capture-delay secondes puis quitte (captures de la doc)
//   --updates-dir     dossier des mises à jour (défaut %LOCALAPPDATA%\RoadDeck\updates ; voir AutoUpdater.cs)
//   --maj-depot-test  tests : fausse release locale (fichiers servis depuis ce dossier, adresses vérifiées comme d'habitude)
//   --maj-setup-args  tests : arguments ajoutés à RoadDeck-Setup.exe (/registre=aucune, /raccourcis=..., /documents=...)
//
// Mise à jour automatique (version installée seulement, jamais un dossier de sources) : AutoUpdater.cs.
//
// Un seul lanceur par port (verrou nommé) : relancer RoadDeck.exe affiche la fenêtre du lanceur déjà ouvert.
// Arrêt propre demandé de l'extérieur (installeur RoadDeck-Setup.exe, mise à jour) : événement nommé
// Local\RoadDeck.Launcher.Quit.<pid> ; le lanceur arrête alors son serveur puis se ferme (comme « Quitter RoadDeck »).
using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace RoadDeck.Launcher
{
    sealed class Options
    {
        public int Port = 8080;
        public int HttpsPort = 8443;
        public string Root;
        public bool Tray;
        public bool NoStart;
        public bool Install;
        public string GameDir;
        public string DocumentsDir;
        public string Capture;
        public int CaptureDelay = 8;
        public string UpdatesDir, UpdateTestRelease, UpdateSetupArgs;
        public readonly Dictionary<string, string> Env = new Dictionary<string, string>();

        public static Options Parse(string[] args)
        {
            var o = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                string Next() => i + 1 < args.Length ? args[++i] : "";
                switch (a.ToLowerInvariant())
                {
                    case "--port": int.TryParse(Next(), out o.Port); break;
                    case "--https-port": int.TryParse(Next(), out o.HttpsPort); break;
                    case "--root": o.Root = Next(); break;
                    case "--tray": o.Tray = true; break;
                    case "--no-start": o.NoStart = true; break;
                    case "--install": o.Install = true; break;
                    case "--game-dir": o.GameDir = Next(); break;
                    case "--documents-dir": o.DocumentsDir = Next(); break;
                    case "--capture": o.Capture = Next(); break;
                    case "--capture-delay": int.TryParse(Next(), out o.CaptureDelay); break;
                    case "--updates-dir": o.UpdatesDir = Next(); break;
                    case "--maj-depot-test": o.UpdateTestRelease = Next(); break;
                    case "--maj-setup-args": o.UpdateSetupArgs = Next(); break;
                    case "--env":
                        var kv = Next();
                        int eq = kv.IndexOf('=');
                        if (eq > 0) o.Env[kv.Substring(0, eq)] = kv.Substring(eq + 1);
                        break;
                }
            }
            if (o.Port <= 0 || o.Port > 65535) o.Port = 8080;
            if (o.HttpsPort < 0 || o.HttpsPort > 65535) o.HttpsPort = 8443;
            o.Root = FindRoot(o.Root);
            return o;
        }

        // Dossier de RoadDeck : celui qui contient server\index.js, à partir du dossier de l'exe en remontant
        static string FindRoot(string given)
        {
            if (!string.IsNullOrEmpty(given) && File.Exists(Path.Combine(given, "server", "index.js"))) return Path.GetFullPath(given);
            var d = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
            for (int k = 0; d != null && k < 6; k++, d = d.Parent)
                if (File.Exists(Path.Combine(d.FullName, "server", "index.js"))) return d.FullName;
            return null;
        }
    }

    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            var opt = Options.Parse(args);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (opt.Root == null)
            {
                MessageBox.Show("RoadDeck.exe doit rester dans le dossier de RoadDeck (à côté des dossiers server et web).\n\n" +
                    "Réinstallez RoadDeck avec RoadDeck-Setup.exe.", "RoadDeck", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            // verrou : un seul lanceur par port ; le second réveille le premier puis s'arrête
            bool created;
            using (var mutex = new Mutex(true, "Local\\RoadDeck.Launcher." + opt.Port, out created))
            using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\RoadDeck.Launcher.Show." + opt.Port))
            {
                if (!created)
                {
                    if (!opt.Tray) show.Set();
                    return 0;
                }
                using (var form = new MainForm(opt))
                {
                    var t = new Thread(() =>
                    {
                        while (true)
                        {
                            show.WaitOne();
                            try { form.BeginInvoke((Action)form.ShowFromTray); } catch { return; }
                        }
                    }) { IsBackground = true, Name = "show" };
                    t.Start();
                    // arrêt propre demandé par l'installeur (mise à jour) : Local\RoadDeck.Launcher.Quit.<pid>
                    using (var quit = new EventWaitHandle(false, EventResetMode.ManualReset, "Local\\RoadDeck.Launcher.Quit." + System.Diagnostics.Process.GetCurrentProcess().Id))
                    {
                        var q = new Thread(() =>
                        {
                            try { quit.WaitOne(); form.BeginInvoke((Action)form.Quit); } catch { }
                        }) { IsBackground = true, Name = "quit" };
                        q.Start();
                        Application.Run(form.Context);
                    }
                }
                GC.KeepAlive(mutex);
            }
            return 0;
        }
    }
}
