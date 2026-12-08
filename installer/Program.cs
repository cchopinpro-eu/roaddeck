// RoadDeck-Setup.exe : installeur et mise à jour de RoadDeck en un seul fichier, sans droits administrateur.
//
// Double-clic : fenêtre « Installer » -> progression -> « Terminé » (ouvre RoadDeck). Ce que fait l'installation :
//   1. vérifie que le jeu est fermé (sinon : « fermez le jeu » et bouton « Réessayer ») ;
//   2. décompresse le paquet embarqué (le zip de la release) dans un dossier temporaire ;
//   3. arrête proprement RoadDeck s'il tourne depuis le dossier d'installation (mise à jour) ;
//   4. lance packaging\install.ps1 du paquet en mode silencieux, avec les choix de la fenêtre : programme dans
//      %LOCALAPPDATA%\Programs\RoadDeck (carte, réglages et caches gardés), plugin et mod, raccourcis, démarrage avec
//      le jeu (HKCU\Software\RoadDeck), pare-feu et voix en option ;
//   5. supprime le dossier temporaire et ouvre RoadDeck.
// Relancé sur une installation existante, il fait la mise à jour (mêmes étapes, données et réglages gardés).
//
// Ligne de commande (« /option=valeur », « /option valeur », « -option » ou « --option ») :
//   /silencieux (/s, /quiet)  sans fenêtre ; code de sortie 0 terminé, 1 erreur, 2 jeu introuvable, 3 jeu lancé
//   /parefeu=oui|non          règles du pare-feu (droits administrateur demandés) ; silencieux : non par défaut
//   /voix=oui|non             téléchargement de la voix (≈ 90 Mo) ; silencieux : non par défaut
//   /lancement-auto=oui|non   démarrer RoadDeck avec le jeu (défaut : choix précédent, sinon oui)
//   /sans-ecran-gps           sans le plugin et le mod de l'écran GPS de la cabine
//   /sans-raccourcis          sans raccourcis
//   /sans-lancer              n'ouvre pas RoadDeck à la fin
//   /jeu=<dossier>            dossier d'Euro Truck Simulator 2 (défaut : recherche automatique)
//   /journal=<fichier>        journal (défaut : %TEMP%\RoadDeck-Setup.log)
//   /lanceur-args=<arguments> arguments de RoadDeck.exe quand il est rouvert à la fin (mise à jour automatique : ceux du
//                             lanceur qui a lancé l'installeur, avec --tray) ; en mode silencieux, RoadDeck est alors
//                             rouvert même si l'installation échoue après l'avoir arrêté
// Jamais par-dessus un dossier de développement (dépôt git ou sources du lanceur dans le dossier cible).
// Options de test (ne touchent ni au vrai jeu, ni au registre, ni à l'installation réelle si on les combine) :
//   /cible=<dossier>          dossier d'installation (défaut %LOCALAPPDATA%\Programs\RoadDeck)
//   /documents=<dossier>      dossier « Documents\Euro Truck Simulator 2 » (mod RoadDeck_Screen.scs)
//   /raccourcis=<dossier>     raccourci créé dans ce dossier au lieu du Bureau et du menu Démarrer
//   /registre=<clé>|aucune    clé du démarrage avec le jeu (défaut HKCU:\Software\RoadDeck ; aucune : rien écrit)
//   /paquet=<zip>             paquet à installer au lieu de celui embarqué
//   /capture=<png>            enregistre l'image de la fenêtre d'accueil puis quitte
//   /capture-fin=<png>        installe tout de suite, enregistre l'image de la fenêtre « Terminé » puis quitte
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace RoadDeck.Setup
{
    sealed class SetupOptions
    {
        public bool Silent, NoScreen, NoShortcuts, NoLaunch;
        public bool? Firewall, Voice, LaunchWithGame;
        public string Target, GameDir, DocumentsDir, ShortcutsDir, Package, Log, Capture, CaptureEnd, LauncherArgs;
        public string RegistryKey = @"HKCU:\Software\RoadDeck";
        public bool Help;
        public readonly List<string> Errors = new List<string>();

        static readonly HashSet<string> WithValue = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "parefeu", "voix", "lancement-auto", "jeu", "journal", "cible", "documents", "raccourcis", "registre", "paquet", "capture", "capture-fin", "lanceur-args" };

        public static SetupOptions Parse(string[] args)
        {
            var o = new SetupOptions();
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i].Trim();
                if (a.Length == 0) continue;
                if (a[0] != '/' && a[0] != '-') { o.Errors.Add("argument inconnu : " + a); continue; }
                a = a.TrimStart('/', '-');
                string name = a, value = null;
                int eq = a.IndexOf('=');
                if (eq > 0) { name = a.Substring(0, eq); value = a.Substring(eq + 1).Trim('"'); }
                name = name.ToLowerInvariant();
                // arguments du lanceur : gardés tels quels (ils peuvent finir par un chemin entre guillemets)
                if (name == "lanceur-args" && eq > 0) value = a.Substring(eq + 1);
                if (value == null && WithValue.Contains(name)) value = i + 1 < args.Length ? args[++i] : "";
                bool? YesNo()
                {
                    var v = (value ?? "").ToLowerInvariant();
                    if (v == "oui" || v == "yes" || v == "1") return true;
                    if (v == "non" || v == "no" || v == "0") return false;
                    o.Errors.Add($"/{name} : oui ou non attendu");
                    return null;
                }
                switch (name)
                {
                    case "silencieux": case "s": case "quiet": case "silent": case "verysilent": o.Silent = true; break;
                    case "parefeu": o.Firewall = YesNo(); break;
                    case "voix": o.Voice = YesNo(); break;
                    case "lancement-auto": o.LaunchWithGame = YesNo(); break;
                    case "sans-ecran-gps": o.NoScreen = true; break;
                    case "sans-raccourcis": o.NoShortcuts = true; break;
                    case "sans-lancer": o.NoLaunch = true; break;
                    case "jeu": o.GameDir = value; break;
                    case "journal": o.Log = value; break;
                    case "cible": o.Target = value; break;
                    case "documents": o.DocumentsDir = value; break;
                    case "raccourcis": o.ShortcutsDir = value; break;
                    case "registre": o.RegistryKey = value; break;
                    case "paquet": o.Package = value; break;
                    case "capture": o.Capture = value; break;
                    case "capture-fin": o.CaptureEnd = value; break;
                    case "lanceur-args": o.LauncherArgs = value ?? ""; break;
                    case "?": case "h": case "aide": case "help": o.Help = true; break;
                    default: o.Errors.Add("option inconnue : /" + name); break;
                }
            }
            o.Target = Path.GetFullPath(string.IsNullOrEmpty(o.Target)
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "RoadDeck")
                : o.Target);
            if (string.IsNullOrEmpty(o.Log)) o.Log = Path.Combine(Path.GetTempPath(), "RoadDeck-Setup.log");
            if (string.IsNullOrEmpty(o.RegistryKey)) o.RegistryKey = "aucune";
            return o;
        }

        public const string Usage =
            "RoadDeck-Setup.exe [/silencieux] [/parefeu=oui|non] [/voix=oui|non] [/lancement-auto=oui|non]\n" +
            "    [/sans-ecran-gps] [/sans-raccourcis] [/sans-lancer] [/jeu=<dossier du jeu>] [/journal=<fichier>]\n" +
            "    [/lanceur-args=<arguments de RoadDeck.exe à la réouverture>]\n\n" +
            "Tests : [/cible=<dossier>] [/documents=<dossier>] [/raccourcis=<dossier>] [/registre=<clé>|aucune]\n" +
            "    [/paquet=<zip>] [/capture=<png>] [/capture-fin=<png>]\n\n" +
            "Codes de sortie : 0 terminé, 1 erreur, 2 jeu introuvable, 3 jeu lancé.";
    }

    static class Program
    {
        [DllImport("kernel32.dll")] static extern bool AttachConsole(int pid);

        [STAThread]
        static int Main(string[] args)
        {
            var o = SetupOptions.Parse(args);
            if (o.Silent) AttachConsole(-1); // messages visibles depuis une invite de commandes (start /wait ...)
            if (o.Help || o.Errors.Count > 0)
            {
                var msg = (o.Errors.Count > 0 ? string.Join("\n", o.Errors) + "\n\n" : "") + SetupOptions.Usage;
                if (o.Silent) Console.Error.WriteLine(msg); else MessageBox.Show(msg, "RoadDeck : installation", MessageBoxButtons.OK, o.Help ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
                return o.Help ? 0 : 1;
            }
            // une seule installation à la fois
            using (var mutex = new Mutex(true, "Local\\RoadDeck.Setup", out bool created))
            {
                if (!created)
                {
                    const string busy = "Une installation de RoadDeck est déjà en cours.";
                    if (o.Silent) Console.Error.WriteLine(busy); else MessageBox.Show(busy, "RoadDeck", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return 1;
                }
                var engine = new Engine(o);
                if (o.Silent) return RunSilent(engine, o);
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var form = new SetupForm(engine, o)) Application.Run(form);
                GC.KeepAlive(mutex);
                return 0;
            }
        }

        static int RunSilent(Engine engine, SetupOptions o)
        {
            engine.Log += (line) => Console.WriteLine(line);
            var choices = new Choices
            {
                Screen = !o.NoScreen,
                Firewall = o.Firewall ?? false,
                Voice = o.Voice ?? false,
                LaunchWithGame = o.LaunchWithGame,
                GameDir = o.GameDir,
            };
            var r = engine.Run(choices);
            // mise à jour automatique (/lanceur-args) : RoadDeck est rouvert aussi après un échec, s'il avait été arrêté
            if (!o.NoLaunch && (r.Code == 0 || (o.LauncherArgs != null && engine.StoppedRoadDeck))) engine.LaunchApp();
            if (r.Code != 0) Console.Error.WriteLine(r.Message);
            return r.Code;
        }
    }
}
