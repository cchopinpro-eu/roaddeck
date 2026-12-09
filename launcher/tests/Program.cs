// Tests des règles de mise à jour automatique du lanceur (launcher\UpdateRules.cs), sans réseau :
//   dotnet run --project launcher\tests
// Choix de l'installeur, adresses autorisées (et redirections), SHA-256, décision « jeu lancé, on attend »,
// anti-boucle, installation depuis les sources, ligne de commande de RoadDeck-Setup.exe.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using RoadDeck.Launcher;

static class Program
{
    static int fails;
    static void Ok(bool cond, string msg) { Console.WriteLine((cond ? "OK    " : "ECHEC ") + msg); if (!cond) fails++; }
    static bool Throws(Action a) { try { a(); return false; } catch { return true; } }

    [DllImport("shell32.dll", SetLastError = true)] static extern IntPtr CommandLineToArgvW([MarshalAs(UnmanagedType.LPWStr)] string cmd, out int n);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
    // découpe une ligne de commande comme Windows le fait pour le programme lancé
    static string[] Argv(string args)
    {
        var p = CommandLineToArgvW("prog.exe " + args, out int n);
        try { return Enumerable.Range(1, n - 1).Select(i => Marshal.PtrToStringUni(Marshal.ReadIntPtr(p, i * IntPtr.Size))).ToArray(); }
        finally { LocalFree(p); }
    }

    const string R = "https://github.com/cchopinpro-eu/roaddeck/releases/download/v1.4.1/";

    static int Main()
    {
        Console.OutputEncoding = Encoding.UTF8;
        var tmp = Path.Combine(Path.GetTempPath(), "roaddeck-maj-tests-" + Guid.NewGuid().ToString("N").Substring(0, 8));
        Directory.CreateDirectory(tmp);
        try { Run(tmp); }
        finally { try { Directory.Delete(tmp, true); } catch { } }
        Console.WriteLine(fails == 0 ? "\nTous les tests des règles de mise à jour passent." : "\n" + fails + " échec(s)");
        return fails == 0 ? 0 : 1;
    }

    static void Run(string tmp)
    {
        // ------------------------------------------------------------------ adresses
        Ok(UpdateRules.IsReleaseUrl(R + "RoadDeck-Setup-1.4.1.exe"), "release GitHub de RoadDeck : acceptée");
        Ok(UpdateRules.IsReleaseUrl("https://github.com/CchopinPro-EU/RoadDeck/releases/download/v1.4.1/RoadDeck-Setup-1.4.1.exe"), "casse du dépôt indifférente");
        Ok(!UpdateRules.IsReleaseUrl("http://github.com/cchopinpro-eu/roaddeck/releases/download/v1.4.1/RoadDeck-Setup-1.4.1.exe"), "http (non chiffré) : refusé");
        Ok(!UpdateRules.IsReleaseUrl("https://github.com/autre/roaddeck/releases/download/v1.4.1/RoadDeck-Setup-1.4.1.exe"), "autre propriétaire : refusé");
        Ok(!UpdateRules.IsReleaseUrl("https://github.com/cchopinpro-eu/roaddeck2/releases/download/v1.4.1/x.exe"), "autre dépôt : refusé");
        Ok(!UpdateRules.IsReleaseUrl("https://github.com.evil.example/cchopinpro-eu/roaddeck/releases/download/v1.4.1/x.exe"), "domaine qui commence par github.com : refusé");
        Ok(!UpdateRules.IsReleaseUrl("https://evil.example/cchopinpro-eu/roaddeck/releases/download/v1.4.1/x.exe"), "autre site : refusé");
        Ok(!UpdateRules.IsReleaseUrl("https://github.com:8443/cchopinpro-eu/roaddeck/releases/download/v1.4.1/x.exe"), "port explicite : refusé");
        Ok(!UpdateRules.IsReleaseUrl("https://user:pw@github.com/cchopinpro-eu/roaddeck/releases/download/v1.4.1/x.exe"), "identifiants dans l'adresse : refusé");
        Ok(!UpdateRules.IsReleaseUrl("https://github.com/cchopinpro-eu/roaddeck/releases/download/../../../evil/repo/releases/download/a/b.exe"), "« .. » : refusé");
        Ok(!UpdateRules.IsReleaseUrl("https://github.com/cchopinpro-eu/roaddeck/releases/download/v1.4.1/%2e%2e%2fx.exe"), "séparateur encodé : refusé");
        Ok(!UpdateRules.IsReleaseUrl("https://github.com/cchopinpro-eu/roaddeck/releases/download/v1.4.1/a/b.exe"), "sous-dossier en trop : refusé");
        Ok(!UpdateRules.IsReleaseUrl("https://github.com/cchopinpro-eu/roaddeck/releases/tag/v1.4.1"), "page de la release (pas un fichier) : refusée");
        Ok(!UpdateRules.IsReleaseUrl("https://github.com/cchopinpro-eu/roaddeck/archive/refs/heads/main.zip"), "archive des sources : refusée");
        Ok(!UpdateRules.IsReleaseUrl(null) && !UpdateRules.IsReleaseUrl("") && !UpdateRules.IsReleaseUrl("pas une adresse"), "adresse vide ou illisible : refusée");
        Ok(UpdateRules.IsAllowedHop("https://objects.githubusercontent.com/github-production-release-asset-2e65be/123?X-Amz-Signature=abc", false), "redirection vers objects.githubusercontent.com : acceptée");
        Ok(UpdateRules.IsAllowedHop("https://release-assets.githubusercontent.com/github-production-release-asset/123?sp=r", false), "redirection vers release-assets.githubusercontent.com : acceptée");
        // adresse réelle servie par GitHub (déc. 2026) : paramètres encodés (%2F, %3B, %3D)
        Ok(UpdateRules.IsAllowedHop("https://release-assets.githubusercontent.com/github-production-release-asset/1485983105/6e8d179a-8e45-4d29-8759-db026f6e0000?sp=r&sv=2018-11-09&sr=b&spr=https&se=2026-12-09T19%3A20%3A00Z&rscd=attachment%3B+filename%3DRoadDeck-Setup-1.5.0.exe&rsct=application%2Foctet-stream&skoid=abc&sig=a%2Bb%2Fc%3D", false), "redirection GitHub avec paramètres encodés (%2F dans la requête) : acceptée");
        Ok(!UpdateRules.IsAllowedHop("https://release-assets.githubusercontent.com/a%2F..%2Fb?x=1", false), "séparateur encodé dans le chemin : toujours refusé");
        Ok(!UpdateRules.IsAllowedHop("https://objects.githubusercontent.com/x", true), "stockage GitHub en première adresse : refusé");
        Ok(!UpdateRules.IsAllowedHop("http://objects.githubusercontent.com/x", false), "redirection en http : refusée");
        Ok(!UpdateRules.IsAllowedHop("https://evil.example/RoadDeck-Setup-1.4.1.exe", false), "redirection vers un autre site : refusée");
        Ok(!UpdateRules.IsAllowedHop("https://objects.githubusercontent.com.evil.example/x", false), "faux stockage GitHub : refusé");

        // ------------------------------------------------------------------ choix de l'installeur (nom attendu)
        Ok(UpdateRules.SetupName("1.4.1") == "RoadDeck-Setup-1.4.1.exe" && UpdateRules.SetupName("1.5.0-beta.1") == "RoadDeck-Setup-1.5.0-beta.1.exe", "nom de l'installeur de la version");
        Ok(UpdateRules.SetupName(null) == null && UpdateRules.SetupName("1.4.1/../x") == null && UpdateRules.SetupName("1..4") == null, "version exotique : pas de nom");

        // ------------------------------------------------------------------ SHA-256
        var hex = new string('a', 64);
        Ok(UpdateRules.ParseSha256(hex + "  RoadDeck-Setup-1.4.1.exe\r\n", "RoadDeck-Setup-1.4.1.exe") == hex, ".sha256 de tools\\release.ps1 lu");
        Ok(UpdateRules.ParseSha256("\uFEFF" + hex.ToUpperInvariant() + " *RoadDeck-Setup-1.4.1.exe", "RoadDeck-Setup-1.4.1.exe") == hex, "BOM, majuscules et « * » (mode binaire) acceptés");
        Ok(UpdateRules.ParseSha256(hex, "RoadDeck-Setup-1.4.1.exe") == hex, "empreinte seule acceptée");
        Ok(UpdateRules.ParseSha256(hex + "  RoadDeck-Setup-1.4.0.exe", "RoadDeck-Setup-1.4.1.exe") == null, "empreinte d'un autre fichier : refusée");
        Ok(UpdateRules.ParseSha256("abc  RoadDeck-Setup-1.4.1.exe", "RoadDeck-Setup-1.4.1.exe") == null && UpdateRules.ParseSha256("", "x") == null, "empreinte illisible : refusée");
        var data = Encoding.UTF8.GetBytes("faux installeur RoadDeck 1.4.1");
        var good = string.Concat(SHA256.Create().ComputeHash(data).Select(b => b.ToString("x2")));
        var f = Path.Combine(tmp, "x.bin");
        File.WriteAllBytes(f, data);
        Ok(UpdateRules.HashMatches(f, good) && UpdateRules.HashMatches(f, good.ToUpperInvariant()), "empreinte calculée = empreinte attendue");
        Ok(!UpdateRules.HashMatches(f, hex) && !UpdateRules.HashMatches(f, null) && !UpdateRules.HashMatches(Path.Combine(tmp, "absent"), good), "empreinte différente, absente ou fichier absent : refusé");

        // ------------------------------------------------------------------ téléchargement (faux GitHub)
        var calls = new List<string>();
        byte[] served = data;
        string shaText = good + "  RoadDeck-Setup-1.4.1.exe";
        string redirectTo = "https://objects.githubusercontent.com/github-production-release-asset/1";
        Func<string, HttpHop> fake = url =>
        {
            calls.Add(url);
            if (url.StartsWith("https://github.com/")) return new HttpHop { Status = 302, Location = redirectTo + "?f=" + Uri.EscapeDataString(url.Split('/').Last()) };
            var name = Uri.UnescapeDataString(url.Substring(url.IndexOf("?f=") + 3));
            var bytes = name.EndsWith(".sha256") ? Encoding.ASCII.GetBytes(shaText) : served;
            return new HttpHop { Status = 200, Body = new MemoryStream(bytes), Length = bytes.Length };
        };
        var dl = new UpdateDownloader(fake);
        var dir = Path.Combine(tmp, "updates");
        var got = dl.FetchVerified(R + "RoadDeck-Setup-1.4.1.exe", R + "RoadDeck-Setup-1.4.1.exe.sha256", "RoadDeck-Setup-1.4.1.exe", dir);
        Ok(got == Path.Combine(dir, "RoadDeck-Setup-1.4.1.exe") && File.ReadAllBytes(got).SequenceEqual(data), "installeur téléchargé (redirection GitHub suivie) et vérifié");
        Ok(File.Exists(got + ".sha256") && !File.Exists(got + ".part"), "empreinte gardée à côté, pas de fichier partiel");
        File.Delete(got);
        served = Encoding.UTF8.GetBytes("installeur modifié");
        bool bad = Throws(() => dl.FetchVerified(R + "RoadDeck-Setup-1.4.1.exe", R + "RoadDeck-Setup-1.4.1.exe.sha256", "RoadDeck-Setup-1.4.1.exe", dir));
        Ok(bad && !File.Exists(Path.Combine(dir, "RoadDeck-Setup-1.4.1.exe")) && !File.Exists(Path.Combine(dir, "RoadDeck-Setup-1.4.1.exe.part")), "empreinte différente : exception, aucun fichier gardé (rien ne sera lancé)");
        served = data;
        redirectTo = "https://evil.example/payload";
        calls.Clear();
        bad = Throws(() => dl.FetchVerified(R + "RoadDeck-Setup-1.4.1.exe", R + "RoadDeck-Setup-1.4.1.exe.sha256", "RoadDeck-Setup-1.4.1.exe", dir));
        Ok(bad && !calls.Any(c => c.Contains("evil.example")), "redirection vers un autre site : refusée AVANT d'être ouverte");
        redirectTo = "https://objects.githubusercontent.com/github-production-release-asset/1";
        calls.Clear();
        bad = Throws(() => dl.FetchVerified("https://evil.example/RoadDeck-Setup-1.4.1.exe", R + "RoadDeck-Setup-1.4.1.exe.sha256", "RoadDeck-Setup-1.4.1.exe", dir));
        Ok(bad && calls.Count == 0, "adresse hors release : rien n'est téléchargé");
        shaText = good + "  RoadDeck-Setup-9.9.9.exe";
        bad = Throws(() => dl.FetchVerified(R + "RoadDeck-Setup-1.4.1.exe", R + "RoadDeck-Setup-1.4.1.exe.sha256", "RoadDeck-Setup-1.4.1.exe", dir));
        Ok(bad && !File.Exists(Path.Combine(dir, "RoadDeck-Setup-1.4.1.exe")), ".sha256 d'un autre fichier : installeur refusé");
        shaText = good + "  RoadDeck-Setup-1.4.1.exe";
        int loops = 0;
        var loopDl = new UpdateDownloader(u => { loops++; return new HttpHop { Status = 302, Location = R + "RoadDeck-Setup-1.4.1.exe" }; });
        Ok(Throws(() => loopDl.DownloadText(R + "x.sha256")) && loops <= 6, "boucle de redirections : arrêtée");
        Ok(Throws(() => dl.FetchVerified(R + "RoadDeck-Setup-1.4.1.exe", R + "RoadDeck-Setup-1.4.1.exe.sha256", "..\\RoadDeck-Setup-1.4.1.exe", dir)), "nom de fichier avec chemin : refusé");

        // fausse release locale (--maj-depot-test) : mêmes vérifications
        var rel = Path.Combine(tmp, "release");
        Directory.CreateDirectory(rel);
        File.WriteAllBytes(Path.Combine(rel, "RoadDeck-Setup-1.4.1.exe"), data);
        File.WriteAllText(Path.Combine(rel, "RoadDeck-Setup-1.4.1.exe.sha256"), good + "  RoadDeck-Setup-1.4.1.exe");
        var local = new UpdateDownloader(UpdateDownloader.LocalRelease(rel));
        got = local.FetchVerified(R + "RoadDeck-Setup-1.4.1.exe", R + "RoadDeck-Setup-1.4.1.exe.sha256", "RoadDeck-Setup-1.4.1.exe", Path.Combine(tmp, "updates2"));
        Ok(File.Exists(got), "fausse release locale : téléchargement vérifié");
        Ok(Throws(() => local.FetchVerified("https://exemple.invalid/RoadDeck-Setup-1.4.1.exe", R + "RoadDeck-Setup-1.4.1.exe.sha256", "RoadDeck-Setup-1.4.1.exe", Path.Combine(tmp, "updates3"))), "fausse release locale : adresse hors release toujours refusée");

        // ------------------------------------------------------------------ versions
        Ok(UpdateRules.CompareVersions("1.4.1", "1.4.0") == 1 && UpdateRules.CompareVersions("1.4.0", "1.4.0") == 0 && UpdateRules.CompareVersions("v1.10.0", "1.9.9") == 1, "comparaison de versions");
        Ok(UpdateRules.CompareVersions("1.4.0-beta", "1.4.0") == -1 && UpdateRules.CompareVersions("x", "1.0.0") == int.MinValue, "préversion plus ancienne ; version illisible");
        var inst = Path.Combine(tmp, "installe");
        Directory.CreateDirectory(Path.Combine(inst, "server"));
        File.WriteAllText(Path.Combine(inst, "server", "package.json"), "{ \"name\": \"roaddeck-server\", \"version\": \"1.4.0\" }");
        Ok(UpdateRules.InstalledVersion(inst) == "1.4.0", "version installée lue dans server\\package.json");
        File.WriteAllText(Path.Combine(inst, "VERSION.txt"), "1.4.0 (abc1234)\r\n");
        Ok(UpdateRules.InstalledVersion(inst) == "1.4.0", "version installée lue dans VERSION.txt");

        // ------------------------------------------------------------------ installation depuis les sources
        Ok(UpdateRules.SourcesReason(inst) != null, "sans install.json : sources, pas de mise à jour automatique");
        File.WriteAllText(Path.Combine(inst, "install.json"), "{\"version\":\"1.4.0\",\"game\":\"D:\\\\Jeux\\\\ETS2\",\"documents\":\"D:\\\\Docs\\\\ETS2\",\"destination\":" + Json(inst) +
            ",\"files\":[\"D:\\\\Jeux\\\\ETS2\\\\bin\\\\win_x64\\\\plugins\\\\roaddeck_telemetry.dll\",\"D:\\\\Jeux\\\\ETS2\\\\bin\\\\win_x64\\\\plugins\\\\roaddeck_screen.dll\"],\"firewall\":true}", new UTF8Encoding(true));
        Ok(UpdateRules.SourcesReason(inst) == null, "version installée (install.json de ce dossier) : mise à jour automatique possible");
        var dev = Path.Combine(tmp, "depot");
        Directory.CreateDirectory(Path.Combine(dev, ".git"));
        File.Copy(Path.Combine(inst, "install.json"), Path.Combine(dev, "install.json"));
        Ok(UpdateRules.SourcesReason(dev) != null, "dépôt git (même avec un install.json) : jamais mis à jour");
        var dev2 = Path.Combine(tmp, "sources");
        Directory.CreateDirectory(Path.Combine(dev2, "launcher"));
        File.WriteAllText(Path.Combine(dev2, "launcher", "RoadDeck.Launcher.csproj"), "<Project />");
        File.Copy(Path.Combine(inst, "install.json"), Path.Combine(dev2, "install.json"));
        Ok(UpdateRules.SourcesReason(dev2) != null, "sources du lanceur présentes : jamais mis à jour");
        var other = Path.Combine(tmp, "copie");
        Directory.CreateDirectory(other);
        File.Copy(Path.Combine(inst, "install.json"), Path.Combine(other, "install.json"));
        Ok(UpdateRules.SourcesReason(other) != null, "install.json d'un autre dossier : pas de mise à jour automatique");
        Ok(UpdateRules.SourcesReason(Path.Combine(tmp, "absent")) != null, "dossier introuvable : rien");

        // ------------------------------------------------------------------ décision
        var now = new DateTime(2026, 12, 8, 20, 0, 0, DateTimeKind.Utc);
        UpdateSituation S(Action<UpdateSituation> set = null)
        {
            var s = new UpdateSituation { Managed = true, Available = true, Version = "1.4.1", SetupKnown = true, Downloaded = true, Auto = true, Now = now };
            set?.Invoke(s);
            return s;
        }
        UpdateStep D(UpdateSituation s) => UpdateRules.Decide(s, out _);
        Ok(D(S()) == UpdateStep.Installer, "téléchargée, jeu fermé, automatique : installation");
        Ok(D(S(s => s.Managed = false)) == UpdateStep.Rien && D(S(s => { s.Managed = false; s.Manual = true; })) == UpdateStep.Rien, "installation depuis les sources : jamais, même demandée");
        Ok(D(S(s => s.Available = false)) == UpdateStep.Rien, "pas de nouvelle version : rien");
        Ok(D(S(s => s.SetupKnown = false)) == UpdateStep.Rien, "release sans installeur vérifiable : rien");
        Ok(D(S(s => s.Downloaded = false)) == UpdateStep.Telecharger, "pas encore téléchargée : téléchargement");
        Ok(D(S(s => { s.Downloaded = false; s.GameRunning = true; })) == UpdateStep.Telecharger, "téléchargement possible pendant que le jeu tourne (rien n'est installé)");
        Ok(D(S(s => { s.Downloaded = false; s.Downloading = true; })) == UpdateStep.Rien, "téléchargement en cours : pas de second");
        Ok(D(S(s => { s.Downloaded = false; s.NextDownloadAt = now.AddMinutes(10); })) == UpdateStep.Rien, "téléchargement raté : nouvel essai plus tard");
        Ok(D(S(s => s.GameRunning = true)) == UpdateStep.AttendreJeu, "jeu lancé : on attend");
        Ok(D(S(s => { s.GameRunning = true; s.Manual = true; })) == UpdateStep.AttendreJeu, "jeu lancé, installation demandée : on attend quand même");
        Ok(D(S(s => s.GameLastSeen = now.AddSeconds(-10))) == UpdateStep.AttendreJeu, "jeu fermé il y a 10 s : on attend encore un peu");
        Ok(D(S(s => s.GameLastSeen = now.AddSeconds(-45))) == UpdateStep.Installer, "jeu fermé depuis 45 s : installation");
        Ok(D(S(s => s.Installing = true)) == UpdateStep.Rien, "installation en cours : pas de seconde");
        Ok(D(S(s => s.Auto = false)) == UpdateStep.Rien, "installation automatique désactivée : rien");
        Ok(D(S(s => { s.Auto = false; s.Manual = true; })) == UpdateStep.Installer, "désactivée mais « Installer maintenant » : installation");
        // anti-boucle
        Ok(D(S(s => s.LastAttempt = now.AddHours(-2))) == UpdateStep.Rien, "essai raté il y a 2 h : pas de nouvel essai automatique");
        Ok(D(S(s => s.LastAttempt = now.AddHours(-23.9))) == UpdateStep.Rien, "essai raté il y a 23 h 54 : toujours pas");
        Ok(D(S(s => s.LastAttempt = now.AddHours(-24))) == UpdateStep.Installer, "essai raté il y a 24 h : nouvel essai (une fois par jour au plus)");
        Ok(D(S(s => { s.LastAttempt = now.AddMinutes(-5); s.Manual = true; })) == UpdateStep.Installer, "essai raté il y a 5 min, mais demandé à la main : installation");
        Ok(UpdateRules.AutoAttemptAllowed(null, now) && !UpdateRules.AutoAttemptAllowed(now, now), "AutoAttemptAllowed");

        // ------------------------------------------------------------------ ligne de commande de l'installeur
        foreach (var a in new[] { "simple", "avec espace", "C:\\Program Files\\RoadDeck\\", "guillemet\"dedans", "fin\\\\", "", "--env", "A=b c" })
            Ok(Argv(UpdateRules.Quote(a)).SequenceEqual(new[] { a }), "argument « " + a + " » transmis tel quel");
        var launcherArgs = new[] { "--port", "8094", "--https-port", "0", "--install", "--env", "ROADDECK_UDP_PORT=30014", "--game-dir", "C:\\Test RD\\jeu\\", "--capture", "x.png", "--tray", "--maj-setup-args", "/registre=aucune /raccourcis=\"C:\\Test RD\\lnk\"" };
        var relaunch = UpdateRules.RelaunchArguments(launcherArgs);
        var back = Argv(relaunch);
        Ok(back.SequenceEqual(new[] { "--port", "8094", "--https-port", "0", "--env", "ROADDECK_UDP_PORT=30014", "--game-dir", "C:\\Test RD\\jeu\\", "--maj-setup-args", "/registre=aucune /raccourcis=\"C:\\Test RD\\lnk\"", "--tray" }),
            "relance : mêmes arguments, sans --install ni --capture, avec --tray (" + relaunch + ")");
        Ok(UpdateRules.RelaunchArguments(new string[0]) == "--tray", "relance sans argument : --tray");
        var m = InstallManifest.Read(inst);
        Ok(m != null && m.Game == "D:\\Jeux\\ETS2" && m.Documents == "D:\\Docs\\ETS2" && m.Screen, "install.json : jeu, documents, écran GPS installé");
        var plan = new SetupPlan { Target = "D:\\Programmes\\RoadDeck", Game = m.Game, Documents = m.Documents, Screen = m.Screen, Log = "C:\\tmp\\maj.log", LauncherArgs = relaunch };
        var argv = Argv(UpdateRules.SetupArguments(plan));
        Ok(argv[0] == "/silencieux" && argv.Contains("/cible=D:\\Programmes\\RoadDeck") && argv.Contains("/jeu=D:\\Jeux\\ETS2") && argv.Contains("/documents=D:\\Docs\\ETS2"), "Setup : silencieux, même dossier, même jeu, mêmes documents");
        Ok(argv.Contains("/parefeu=non") && argv.Contains("/voix=non") && argv.Contains("/sans-raccourcis") && !argv.Any(x => x.StartsWith("/lancement-auto")) && !argv.Contains("/sans-ecran-gps"), "Setup : choix existants gardés (pare-feu, voix, démarrage avec le jeu, écran GPS)");
        Ok(argv.Contains("/lanceur-args=" + relaunch) && argv.Contains("/journal=C:\\tmp\\maj.log"), "Setup : arguments du lanceur intacts, journal");
        plan.Screen = false; plan.Extra = "/registre=aucune";
        argv = Argv(UpdateRules.SetupArguments(plan));
        Ok(argv.Contains("/sans-ecran-gps") && argv.Last() == "/registre=aucune", "Setup : sans écran GPS s'il n'était pas installé ; options de test à la fin");
        File.WriteAllText(Path.Combine(other, "install.json"), "{\"files\":[\"D:\\\\Jeux\\\\ETS2\\\\bin\\\\win_x64\\\\plugins\\\\roaddeck_telemetry.dll\"]}");
        Ok(InstallManifest.Read(other).Screen == false && InstallManifest.Read(Path.Combine(tmp, "absent")) == null, "install.json sans écran GPS ; absent : null");
        Ok(UpdateRules.SetupExitMessage(0) == null && UpdateRules.SetupExitMessage(3).Contains("jeu") && UpdateRules.SetupExitMessage(1).Contains("échoué"), "messages des codes de sortie du Setup");
    }

    static string Json(string s) => "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
}
