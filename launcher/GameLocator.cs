// Recherche d'Euro Truck Simulator 2 et détection du jeu lancé, partagées par le lanceur RoadDeck.exe (GameInstall.cs)
// et l'installeur RoadDeck-Setup.exe (installer\). Même logique que Find-Game et Test-GameRunning de packaging\install.ps1.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace RoadDeck.Launcher
{
    static class GameLocator
    {
        public const string GameName = "Euro Truck Simulator 2";

        // Documents\Euro Truck Simulator 2 (profils, journal du jeu, dossier mod)
        public static string DefaultDocumentsDir() => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), GameName);

        public static bool IsGameDir(string d)
        {
            try { return !string.IsNullOrEmpty(d) && File.Exists(Path.Combine(d, "bin", "win_x64", "eurotrucks2.exe")) && File.Exists(Path.Combine(d, "def.scs")); }
            catch { return false; }
        }

        [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder name, ref int size);

        // chemin de l'exe d'un processus (y compris 64 bits depuis un processus 32 bits), null si illisible
        public static string ImagePath(int pid)
        {
            var h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
            if (h == IntPtr.Zero) return null;
            try { var sb = new StringBuilder(1024); int n = sb.Capacity; return QueryFullProcessImageName(h, 0, sb, ref n) ? sb.ToString() : null; }
            finally { CloseHandle(h); }
        }

        // le jeu tourne-t-il depuis ce dossier ? (dir null : n'importe quel dossier ; chemin illisible : on suppose que oui)
        public static bool GameRunningIn(string dir)
        {
            try
            {
                foreach (var p in Process.GetProcessesByName("eurotrucks2"))
                {
                    if (dir == null) return true;
                    var exe = ImagePath(p.Id);
                    if (exe == null || exe.StartsWith(Path.GetFullPath(dir).TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase)) return true;
                }
            }
            catch { }
            return false;
        }

        // journal du jeu (dernier lancement), bibliothèques Steam, clé de désinstallation, emplacements courants
        public static string Find(string documentsDir)
        {
            var c = new List<string>();
            try
            {
                var log = Path.Combine(documentsDir ?? DefaultDocumentsDir(), "game.log.txt");
                if (File.Exists(log))
                {
                    string txt;
                    using (var fs = new FileStream(log, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                    using (var r = new StreamReader(fs, Encoding.Default)) txt = r.ReadToEnd();
                    var ms = Regex.Matches(txt, @"\[fs\] device (.+?)[\\/](?:base|def)\.scs mounted");
                    if (ms.Count > 0) c.Add(ms[ms.Count - 1].Groups[1].Value.Replace('/', '\\'));
                }
            }
            catch { }
            foreach (var (hive, key, names) in new[] {
                (Registry.CurrentUser, @"Software\Valve\Steam", new[] { "SteamPath", "InstallPath" }),
                (Registry.LocalMachine, @"SOFTWARE\WOW6432Node\Valve\Steam", new[] { "InstallPath", "SteamPath" }) })
            {
                try
                {
                    using (var k = hive.OpenSubKey(key))
                    {
                        if (k == null) continue;
                        foreach (var n in names)
                        {
                            var v = k.GetValue(n) as string;
                            if (string.IsNullOrEmpty(v)) continue;
                            var steam = v.Replace('/', '\\');
                            c.Add(Path.Combine(steam, "steamapps", "common", GameName));
                            var vdf = Path.Combine(steam, "steamapps", "libraryfolders.vdf");
                            if (File.Exists(vdf))
                                foreach (Match m in Regex.Matches(File.ReadAllText(vdf), "\"path\"\\s+\"([^\"]+)\""))
                                    c.Add(Path.Combine(m.Groups[1].Value.Replace("\\\\", "\\"), "steamapps", "common", GameName));
                        }
                    }
                }
                catch { }
            }
            try
            {
                using (var k = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Steam App 227300"))
                    if (k?.GetValue("InstallLocation") is string loc && loc.Length > 0) c.Add(loc);
            }
            catch { }
            foreach (var drive in new[] { "C", "D", "E", "F", "G" })
            {
                c.Add($@"{drive}:\Games\{GameName}");
                c.Add($@"{drive}:\SteamLibrary\steamapps\common\{GameName}");
                c.Add($@"{drive}:\Program Files (x86)\Steam\steamapps\common\{GameName}");
                c.Add($@"{drive}:\{GameName}");
            }
            foreach (var d in c) if (IsGameDir(d)) return Path.GetFullPath(d);
            return null;
        }
    }
}
