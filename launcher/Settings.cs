// Réglages du lanceur (%LOCALAPPDATA%\RoadDeck\launcher.ini), lancement avec Windows, lien /go, pare-feu.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace RoadDeck.Launcher
{
    sealed class Settings
    {
        readonly string file;
        readonly Dictionary<string, string> values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        public Settings(int port)
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RoadDeck");
            file = Path.Combine(dir, port == 8080 ? "launcher.ini" : $"launcher-{port}.ini");
            try
            {
                foreach (var line in File.ReadAllLines(file, Encoding.UTF8))
                {
                    int eq = line.IndexOf('=');
                    if (eq > 0) values[line.Substring(0, eq).Trim()] = line.Substring(eq + 1).Trim();
                }
            }
            catch { }
        }

        public string Get(string k) => values.TryGetValue(k, out var v) ? v : null;

        public void Set(string k, string v)
        {
            values[k] = v ?? "";
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                var sb = new StringBuilder();
                foreach (var kv in values) sb.Append(kv.Key).Append('=').Append(kv.Value).Append("\r\n");
                File.WriteAllText(file, sb.ToString(), new UTF8Encoding(false));
            }
            catch { }
        }
    }

    // « Lancer avec Windows » : HKCU\...\Run\RoadDeck = "RoadDeck.exe" --tray
    static class Startup
    {
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        static string Name(Options o) => o.Port == 8080 ? "RoadDeck" : "RoadDeck " + o.Port;

        static string Command(Options o)
        {
            var exe = Process.GetCurrentProcess().MainModule.FileName;
            var cmd = $"\"{exe}\" --tray";
            if (o.Port != 8080) cmd += " --port " + o.Port;
            if (o.HttpsPort != 8443) cmd += " --https-port " + o.HttpsPort;
            return cmd;
        }

        public static bool Enabled(Options o)
        {
            try { using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) return k?.GetValue(Name(o)) is string s && s.Length > 0; }
            catch { return false; }
        }

        public static void Set(Options o, bool on)
        {
            try
            {
                using (var k = Registry.CurrentUser.CreateSubKey(RunKey))
                {
                    if (on) k.SetValue(Name(o), Command(o));
                    else if (k.GetValue(Name(o)) != null) k.DeleteValue(Name(o));
                }
            }
            catch { }
        }

        // l'exe a été déplacé (nouvelle version installée ailleurs) : la commande enregistrée est remise à jour
        public static void Refresh(Options o) { if (Enabled(o)) Set(o, true); }
    }

    // « Démarrer avec le jeu » : le plugin de télémétrie (plugin/autolaunch.h) lance RoadDeck quand le jeu le charge,
    // s'il ne tourne pas déjà. Réglages lus par le plugin : HKCU\Software\RoadDeck
    //   LaunchCommand  = "<RoadDeck.exe>" --tray   (réécrit à chaque démarrage du lanceur principal : suit un déplacement)
    //   LaunchWithGame = 1 | 0                      (absent = 1)
    //   Port           = port HTTP sondé par le plugin (8080)
    // Seul le lanceur principal (port 8080) s'enregistre : une instance de test ne remplace pas la commande.
    static class GameLaunch
    {
        const string Key = @"Software\RoadDeck";

        public static bool Enabled()
        {
            try { using (var k = Registry.CurrentUser.OpenSubKey(Key)) return !(k?.GetValue("LaunchWithGame") is int v) || v != 0; }
            catch { return true; }
        }

        public static void Set(bool on)
        {
            try { using (var k = Registry.CurrentUser.CreateSubKey(Key)) k.SetValue("LaunchWithGame", on ? 1 : 0, RegistryValueKind.DWord); }
            catch { }
        }

        public static void Register(Options o)
        {
            if (o.Port != 8080) return;
            try
            {
                var exe = Process.GetCurrentProcess().MainModule.FileName;
                using (var k = Registry.CurrentUser.CreateSubKey(Key))
                {
                    k.SetValue("LaunchCommand", $"\"{exe}\" --tray", RegistryValueKind.String);
                    k.SetValue("Port", o.Port, RegistryValueKind.DWord);
                }
            }
            catch { }
        }
    }

    // Lien roaddeck.digi-nord.eu/go : server\data\discover.json { "enabled": true|false, ... } (lu par server/discover.js)
    static class Discover
    {
        static string File_(Options o) => Path.Combine(o.Root, "server", "data", "discover.json");

        static Dictionary<string, object> Read(Options o)
        {
            try { return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(File_(o), Encoding.UTF8)) ?? new Dictionary<string, object>(); }
            catch { return new Dictionary<string, object>(); }
        }

        public static bool Enabled(Options o)
        {
            var m = Read(o);
            if (m.TryGetValue("enabled", out var v) && v is bool b) return b;
            return o.Port == 8080; // défaut du serveur : activé sur l'instance principale
        }

        public static void Set(Options o, bool on)
        {
            var m = Read(o);
            m["enabled"] = on;
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(File_(o)));
                File.WriteAllText(File_(o), new JavaScriptSerializer().Serialize(m), new UTF8Encoding(false));
            }
            catch { }
        }
    }

    // Règles du pare-feu Windows (réseau privé) : mêmes noms que packaging\install.ps1, droits administrateur demandés
    static class Firewall
    {
        public static bool Allow(Options o)
        {
            var rules = new StringBuilder();
            void Rule(string name, string proto, int port)
            {
                rules.Append($"netsh advfirewall firewall delete rule name='{name}' | Out-Null; ");
                rules.Append($"netsh advfirewall firewall add rule name='{name}' dir=in action=allow protocol={proto} localport={port} profile=private,domain | Out-Null; ");
            }
            Rule("RoadDeck " + o.Port, "TCP", o.Port);
            if (o.HttpsPort > 0) Rule("RoadDeck " + o.HttpsPort, "TCP", o.HttpsPort);
            if (o.Port == 8080) Rule("RoadDeck 80", "TCP", 80);
            Rule("RoadDeck mDNS", "UDP", 5353);
            try
            {
                var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -WindowStyle Hidden -Command \"" + rules.ToString().Replace("\"", "\\\"") + "\"")
                { Verb = "runas", UseShellExecute = true, WindowStyle = ProcessWindowStyle.Hidden };
                using (var p = Process.Start(psi)) { p.WaitForExit(30000); return p.ExitCode == 0; }
            }
            catch { return false; } // droits refusés
        }
    }
}
